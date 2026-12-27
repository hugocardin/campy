import BookmarkToggle from "@/components/bookmarks/BookmarkToggle";
import MessageParkButton from "@/components/messaging/MessageParkButton";
import CampgroundHeroGallery from "@/components/campground/CampgroundHeroGallery";
import CampgroundLocationMapDynamic from "@/components/campground/CampgroundLocationMapDynamic";
import CampgroundReviewsClient from "@/components/campground/CampgroundReviewsClient";
import CampgroundSiteCard from "@/components/campground/CampgroundSiteCard";
import CampgroundStayPanel from "@/components/campground/CampgroundStayPanel";
import { PaymentCurrencyNote } from "@/components/currency/PaymentCurrencyNote";
import RatingSummary from "@/components/campground/RatingSummary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { isCampgroundBookmarked } from "@/data/bookmarks/is-campground-bookmarked";
import { getAmenitiesForCampground } from "@/data/campgrounds/get-campground-amenities";
import { getCampgroundById } from "@/data/campgrounds/get-campground";
import { getCampgroundAgeBands } from "@/data/campgrounds/get-campground-age-bands";
import { getCampgroundGalleryPhotos } from "@/data/campgrounds/get-campground-gallery-photos";
import { getCampgroundPetFees } from "@/data/campgrounds/get-campground-pet-fees";
import { getSitesOfCampground } from "@/data/campgrounds/get-campground-sites";
import { getCampgroundGuestSeasonal } from "@/data/campgrounds/get-campground-guest-seasonal";
import { parseStayType } from "@/lib/stay-type";
import { isUuid as isSeasonUuid } from "@/lib/is-uuid";
import { canModerateCampgroundReviews } from "@/data/reviews/can-moderate-campground-reviews";
import { canOwnerReplyCampgroundReviews } from "@/data/reviews/can-owner-reply-campground-reviews";
import { getCampgroundReviewStats } from "@/data/reviews/get-campground-review-stats";
import { getCampgroundReviews } from "@/data/reviews/get-campground-reviews";
import { getMyCampgroundReviewsForCampground } from "@/data/reviews/get-my-campground-reviews";
import { getMyFlaggedReviewIdsForCampground } from "@/data/reviews/get-my-flagged-review-ids";
import { getMyReviewableBookingsForCampground } from "@/data/reviews/get-my-reviewable-bookings";
import { Amenity } from "@/entities/amenity";
import type {
  CampgroundReview,
  ReviewableBooking,
} from "@/entities/campground-review";
import { Link } from "@/i18n/navigation";
import { authRedirectTarget } from "@/lib/auth-redirect";
import { DbErrorCode } from "@/lib/errors";
import { createClient } from "@/lib/supabase/server";
import {
  ELECTRICITY_AMP_MESSAGE_KEYS,
  ELECTRICITY_AMP_SUMMARY_JOINER,
  formatElectricityAmpsWithLabels,
  type ElectricityAmp,
  unionElectricityAmps,
} from "@/lib/electricity-amps";
import {
  parseBookStayQuery,
  stayPartyFromBookQuery,
} from "@/lib/bookings/book-query";
import { stayPartyCapacityCount } from "@/lib/age-band-pricing";
import { bookingEarliestCheckInUtcDate } from "@/lib/bookings/create";
import { isSimulatedPaymentsEnabled } from "@/lib/bookings/simulated-pay";
import { formatGuestBrowsePrice } from "@/lib/currency-exchange";
import { loadDisplayCurrencyState } from "@/lib/display-currency";
import { campgroundHeroPhotoUrls } from "@/lib/campground-hero-photos";
import { hasValidCampgroundLocation } from "@/lib/campground-location";
import { parseSearchStayDates } from "@/lib/campground-search";
import { formatCanadianDateTime } from "@/lib/format-locale";
import { formatListingCampgroundLocation } from "@/lib/format-campground-location";
import { bilingualAlternates } from "@/lib/locale-alternates";
import { isUuid } from "@/lib/is-uuid";
import { normalizeSitePhotoUrls } from "@/lib/park-media";
import { routes } from "@/lib/routes";
import { toSafeHttpUrl } from "@/lib/safe-http-url";
import { amenityCodeCanonicalKey } from "@/lib/guest-amenity-codes";
import {
  DEFAULT_CAMPGROUND_PET_FEES,
  nightlyPriceWithPetFee,
  siteMatchesPetCount,
} from "@/lib/pet-fees";
import { siteEffectiveNightlyPrice } from "@/lib/site-effective-price";
import { formatRigLength, parseRigLengthUnit } from "@/lib/site-rig-length";
import { translateCode } from "@/lib/translate-code";
import { ArrowLeft, MapPin } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

const PAGE_NAMESPACE = "campgrounds.CampgroundDetailsPage" as const;

type PageProps = {
  params: Promise<{ locale: string; id: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

type Translator = {
  (key: string): string;
  has: (key: string) => boolean;
};

export async function generateMetadata({ params }: PageProps) {
  const { id } = await params;
  const t = await getTranslations(PAGE_NAMESPACE);

  if (!isUuid(id)) {
    return {
      title: t("meta.titleFallback"),
      description: t("meta.descriptionFallback"),
    };
  }

  const result = await getCampgroundById(id);

  if (!result.success) {
    return {
      title: t("meta.titleFallback"),
      description: t("meta.descriptionFallback"),
    };
  }

  return {
    title: t("meta.title", { name: result.data.name }),
    description: t("meta.description", { name: result.data.name }),
    alternates: await bilingualAlternates(routes.campgroundDetail(id)),
  };
}

function groupAmenitiesForLocale(
  amenities: Amenity[],
  tAmenities: Translator,
  locale: string,
) {
  const grouped = amenities.reduce(
    (acc, amenity) => {
      const category = amenity.category_code?.trim() || "";
      if (!acc[category]) acc[category] = [];
      acc[category].push(amenity);
      return acc;
    },
    {} as Record<string, Amenity[]>,
  );

  return Object.entries(grouped)
    .map(([category, items]) => {
      const categoryLabel = translateCode(tAmenities, "categories", category);
      const sortedItems = [...items].sort((a, b) =>
        translateCode(tAmenities, "codes", a.code).localeCompare(
          translateCode(tAmenities, "codes", b.code),
          locale,
        ),
      );
      return { category, categoryLabel, items: sortedItems };
    })
    .sort((a, b) => a.categoryLabel.localeCompare(b.categoryLabel, locale));
}

export default async function CampgroundDetailsPage({
  params,
  searchParams,
}: PageProps) {
  const { locale, id } = await params;
  const query = await searchParams;
  const rawRigUnit = query.rigUnit;
  const primaryRigUnit = parseRigLengthUnit(
    Array.isArray(rawRigUnit) ? rawRigUnit[0] : rawRigUnit,
  );
  // Stay nights / guests from search → detail → book (#97).
  const stayQuery = parseBookStayQuery(query);
  const seasonalBrowse = parseStayType(
    Array.isArray(query.stayType) ? query.stayType[0] : query.stayType,
  ) === "seasonal";
  const requestedSeasonIdRaw = Array.isArray(query.seasonId)
    ? query.seasonId[0]
    : query.seasonId;
  const requestedSeasonId =
    requestedSeasonIdRaw && isSeasonUuid(requestedSeasonIdRaw)
      ? requestedSeasonIdRaw
      : undefined;
  // Same earliest check-in as search cards so past/stale dates fall back to
  // undated (+ guests) pricing instead of a dated average (#97 round-3).
  const earliestCheckInUtc = bookingEarliestCheckInUtcDate();
  const stay = parseSearchStayDates({
    checkIn: stayQuery.checkIn,
    lastNight: stayQuery.lastNight,
    earliestCheckInUtc,
  });

  if (!isUuid(id)) {
    notFound();
  }

  const supabase = await createClient();

  // Parallel auth + catalog loads; reviewable / own reviews chain off getUser.
  const userPromise = supabase.auth.getUser();
  const reviewablePromise = userPromise.then(async ({ data: { user: u } }) => {
    if (!u) {
      return {
        user: null as typeof u,
        reviewable: null,
        myReviews: null,
        canModerate: false,
        canOwnerReply: false,
        flaggedReviewIds: [] as string[],
      };
    }
    const [
      reviewable,
      myReviews,
      moderateResult,
      ownerReplyResult,
      flaggedResult,
    ] = await Promise.all([
      getMyReviewableBookingsForCampground(u.id, id),
      getMyCampgroundReviewsForCampground(id),
      canModerateCampgroundReviews(id),
      canOwnerReplyCampgroundReviews(id),
      getMyFlaggedReviewIdsForCampground(id),
    ]);
    return {
      user: u,
      reviewable,
      myReviews,
      canModerate: moderateResult.success ? moderateResult.data : false,
      canOwnerReply: ownerReplyResult.success ? ownerReplyResult.data : false,
      flaggedReviewIds: flaggedResult.success ? flaggedResult.data : [],
    };
  });

  // Only wait on canModerate (cache-shared with the auth bundle) — not the
  // full reviewable/myReviews/flagged fan-out — so anon list stays fast.
  const reviewsPromise = userPromise.then(async ({ data: { user: u } }) => {
    let includeModeratorHidden = false;
    if (u) {
      const moderateResult = await canModerateCampgroundReviews(id);
      includeModeratorHidden =
        moderateResult.success && moderateResult.data === true;
    }
    return getCampgroundReviews(id, undefined, { includeModeratorHidden });
  });

  const [
    campgroundResult,
    sitesResult,
    amenitiesResult,
    statsResult,
    reviewsResult,
    authBundle,
    ageBandsResult,
    petFeesResult,
    galleryResult,
    seasonalResult,
  ] = await Promise.all([
    getCampgroundById(id),
    getSitesOfCampground(id),
    getAmenitiesForCampground(id),
    getCampgroundReviewStats(id),
    reviewsPromise,
    reviewablePromise,
    getCampgroundAgeBands(id),
    getCampgroundPetFees(id),
    getCampgroundGalleryPhotos(id),
    seasonalBrowse
      ? getCampgroundGuestSeasonal(id)
      : Promise.resolve({ success: true as const, data: [] }),
  ]);

  if (!campgroundResult.success) {
    if (campgroundResult.errorCode === DbErrorCode.DB_NOT_FOUND) {
      notFound();
    }
    throw new Error(campgroundResult.errorCode ?? "campground_load_failed");
  }

  const campground = campgroundResult.data;
  const safeWebsite = toSafeHttpUrl(campground.website);
  const websiteLabel = campground.website?.trim() || safeWebsite;

  const user = authBundle.user;
  let reviewableBookings: ReviewableBooking[] = [];
  let myReviews: CampgroundReview[] = [];
  const canModerate = authBundle.canModerate === true;
  const canOwnerReply = authBundle.canOwnerReply === true;
  const flaggedReviewIds = authBundle.flaggedReviewIds ?? [];
  if (authBundle.reviewable) {
    if (authBundle.reviewable.success) {
      reviewableBookings = authBundle.reviewable.data;
    } else {
      console.error(
        "reviewable bookings load failed",
        authBundle.reviewable.errorCode,
        authBundle.reviewable.details,
      );
    }
  }
  if (authBundle.myReviews) {
    if (authBundle.myReviews.success) {
      myReviews = authBundle.myReviews.data;
    } else {
      console.error(
        "own reviews load failed",
        authBundle.myReviews.errorCode,
        authBundle.myReviews.details,
      );
    }
  }
  const bookmarked = user
    ? await isCampgroundBookmarked(id, user.id)
    : null;
  const detailReturnTo = routes.campgroundDetail(id, {
    ...(primaryRigUnit ? { rigUnit: primaryRigUnit } : {}),
    ...(stayQuery.checkIn ? { checkIn: stayQuery.checkIn } : {}),
    ...(stayQuery.lastNight ? { lastNight: stayQuery.lastNight } : {}),
    ...(stayQuery.guests != null ? { guests: stayQuery.guests } : {}),
    ...(stayQuery.adults != null ? { adults: stayQuery.adults } : {}),
    ...(stayQuery.childAges != null ? { childAges: stayQuery.childAges } : {}),
    ...(stayQuery.pets != null ? { pets: stayQuery.pets } : {}),
    ...(seasonalBrowse ? { stayType: "seasonal" as const } : {}),
    ...(seasonalBrowse && requestedSeasonId
      ? { seasonId: requestedSeasonId }
      : {}),
  });

  const t = await getTranslations(PAGE_NAMESPACE);
  const tc = await getTranslations("common");
  const tAmenities = await getTranslations("amenities");
  const tSites = await getTranslations("sites");
  const bookingEnabled = isSimulatedPaymentsEnabled();

  if (!sitesResult.success) {
    console.error("sites load failed", sitesResult.errorCode, sitesResult.details);
  }
  if (!amenitiesResult.success) {
    console.error(
      "amenities load failed",
      amenitiesResult.errorCode,
      amenitiesResult.details,
    );
  }
  if (!statsResult.success) {
    console.error(
      "review stats load failed",
      statsResult.errorCode,
      statsResult.details,
    );
  }
  if (!reviewsResult.success) {
    console.error(
      "reviews load failed",
      reviewsResult.errorCode,
      reviewsResult.details,
    );
  }
  if (!ageBandsResult.success) {
    console.error(
      "age bands load failed",
      ageBandsResult.errorCode,
      ageBandsResult.details,
    );
  }
  if (!petFeesResult.success) {
    console.error(
      "pet fees load failed",
      petFeesResult.errorCode,
      petFeesResult.details,
    );
  }
  if (!galleryResult.success) {
    console.error(
      "gallery photos load failed",
      galleryResult.errorCode,
      galleryResult.details,
    );
  }

  const allSites = sitesResult.success ? sitesResult.data : null;
  const ageBands = ageBandsResult.success ? ageBandsResult.data : [];
  const petFeesKnown = petFeesResult.success;
  const petFees = petFeesKnown
    ? petFeesResult.data
    : DEFAULT_CAMPGROUND_PET_FEES;
  const stayParty = stayPartyFromBookQuery(stayQuery);
  const guestsFilter = stayQuery.guests;
  const petsFilter = stayQuery.pets ?? 0;
  const guestsFilterActive = guestsFilter != null;
  const petsFilterActive = petsFilter > 0;
  const capacityFilter =
    stayParty == null
      ? guestsFilter
      : stayPartyCapacityCount(stayParty, ageBands);
  const amenities = amenitiesResult.success ? amenitiesResult.data : null;
  // Unknown amenities must not be treated as "not pet-friendly".
  const petEligibilityKnown = amenities != null;
  const petFriendly =
    amenities?.some(
      (amenity) => amenityCodeCanonicalKey(amenity.code) === "PET_FRIENDLY",
    ) ?? false;
  // A25 / #162: when the party is set, hide sites below capacity (same as search RPC).
  // #165: pets > 0 also hide sites that disallow that pet count, once amenities loaded.
  const seasonalSeasons = seasonalResult.success ? seasonalResult.data : [];
  const selectedSeason =
    seasonalSeasons.find((season) => season.seasonId === requestedSeasonId) ??
    seasonalSeasons.find((season) =>
      season.sites.some((site) => site.available),
    ) ??
    seasonalSeasons[0] ??
    null;
  const seasonalSiteById = new Map(
    (selectedSeason?.sites ?? []).map((site) => [site.siteId, site]),
  );
  const sites =
    allSites == null
      ? null
      : allSites.filter((site) => {
          if (seasonalBrowse) {
            const seasonalSite = seasonalSiteById.get(site.id);
            if (!seasonalSite?.available) return false;
          } else if (site.stay_mode === "seasonal") {
            return false;
          }
          if (capacityFilter != null && site.max_guests < capacityFilter) {
            return false;
          }
          if (!petEligibilityKnown) return true;
          return siteMatchesPetCount(petsFilter, petFriendly, site.max_pets);
        });
  const partyPriceContext =
    stayParty == null
      ? null
      : { party: stayParty, ageBands };
  const sitesCapacityFiltered =
    allSites != null &&
    (guestsFilterActive || (petsFilterActive && petEligibilityKnown)) &&
    sites != null &&
    sites.length < allSites.length;
  const reviewStats = statsResult.success ? statsResult.data : null;
  const reviewsPage = reviewsResult.success ? reviewsResult.data : null;
  const reviews: CampgroundReview[] | null = reviewsPage?.reviews ?? null;
  const reviewsHasMore = reviewsPage?.hasMore ?? false;
  const reviewsNextCursor = reviewsPage?.nextCursor ?? null;
  const signInHref = routes.auth({
    redirect: authRedirectTarget(routes.campgroundDetail(id), ""),
  });
  const groupedAmenities =
    amenities != null
      ? groupAmenitiesForLocale(amenities, tAmenities, locale)
      : [];
  const electricityAmpLabel = (amp: ElectricityAmp) =>
    tSites(`electricityAmps.${ELECTRICITY_AMP_MESSAGE_KEYS[amp]}`);
  const campgroundAmpsList =
    sites != null
      ? formatElectricityAmpsWithLabels(
          unionElectricityAmps(sites.map((site) => site.electricity_amps)),
          electricityAmpLabel,
          ELECTRICITY_AMP_SUMMARY_JOINER,
        )
      : null;

  const locationLine = formatListingCampgroundLocation(
    {
      city: campground.city,
      province: campground.province,
      country: campground.country,
    },
    locale,
  );
  const galleryPhotos = galleryResult.success ? galleryResult.data : [];
  const heroPhotos = campgroundHeroPhotoUrls(
    campground.coverPhoto,
    galleryPhotos,
  );
  const tUnits = await getTranslations("common.units");
  const displayCurrency = await loadDisplayCurrencyState();

  const siteNightlyPrice = (site: NonNullable<typeof sites>[number]) => {
    const nightly =
      siteEffectiveNightlyPrice(
        Number(site.price_per_night),
        site.pricing_rules ?? {},
        stay?.checkIn ?? null,
        stay?.checkOut ?? null,
        stayQuery.guests,
        partyPriceContext,
      ) ?? Number(site.price_per_night);
    return petFeesKnown
      ? nightlyPriceWithPetFee(nightly, petsFilter, petFees, stay?.nights)
      : nightly;
  };

  const finiteSitePrices =
    sites?.map((site) => siteNightlyPrice(site)).filter(Number.isFinite) ?? [];
  const startingNightly =
    finiteSitePrices.length > 0 ? Math.min(...finiteSitePrices) : null;
  const stayPanelNoPriceLabel =
    sites == null
      ? t("stayPanelSitesUnavailable")
      : sites.length === 0
        ? t("stayPanelNoMatchingSites")
        : t("stayPanelNoPrice");
  const seasonalSiteRates =
    sites
      ?.map((site) => seasonalSiteById.get(site.id)?.seasonalRate)
      .filter((rate): rate is number => rate != null && Number.isFinite(rate)) ??
    [];
  const startingSeasonal =
    seasonalSiteRates.length > 0 ? Math.min(...seasonalSiteRates) : null;
  const startingPriceLabel = formatGuestBrowsePrice(
    seasonalBrowse ? startingSeasonal : startingNightly,
    locale,
    campground.priceCurrency,
    displayCurrency.currency,
    displayCurrency.rates,
    { fractionDigits: 2 },
  );

  const formatStayNight = (iso: string) =>
    formatCanadianDateTime(locale, new Date(`${iso}T00:00:00Z`), {
      dateStyle: "medium",
      timeZone: "UTC",
    });

  const stayLines: { label: string; value: string }[] = [];
  if (seasonalBrowse && selectedSeason) {
    stayLines.push({
      label: t("stayPanelDates"),
      value: `${formatStayNight(selectedSeason.startDate)} – ${formatStayNight(selectedSeason.endDate)}`,
    });
  } else if (stay) {
    stayLines.push({
      label: t("stayPanelDates"),
      value: `${formatStayNight(stay.checkIn)} – ${formatStayNight(stay.lastNight)}`,
    });
  }
  if (stayQuery.adults != null) {
    stayLines.push({
      label: t("stayPanelAdults"),
      value: t("stayPanelAdultsValue", { count: stayQuery.adults }),
    });
  }
  if (stayQuery.childAges != null && stayQuery.childAges.length > 0) {
    stayLines.push({
      label: t("stayPanelChildren"),
      value: t("stayPanelChildrenValue", { count: stayQuery.childAges.length }),
    });
  }
  if (stayQuery.guests != null && stayQuery.adults == null) {
    stayLines.push({
      label: t("stayPanelGuests"),
      value: t("stayPanelGuestsValue", { count: stayQuery.guests }),
    });
  }
  if (stayQuery.pets != null && stayQuery.pets > 0) {
    stayLines.push({
      label: t("stayPanelPets"),
      value: t("stayPanelPetsValue", { count: stayQuery.pets }),
    });
  }

  const mapCampground = {
    ...campground,
    // Gallery-only parks have no cover; reuse the hero photo on the map card.
    coverPhoto: heroPhotos.usedPlaceholder ? null : heroPhotos.urls[0],
    minPricePerNight: startingNightly ?? campground.minPricePerNight,
    averageRating: reviewStats?.averageRating ?? campground.averageRating,
    reviewCount: reviewStats?.reviewCount ?? campground.reviewCount,
  };

  return (
    <div className="container mx-auto px-4 py-6 sm:px-6 lg:px-8">
      <div className="mb-4">
        <Button variant="ghost" size="sm" asChild>
          <Link href={routes.home()}>
            <ArrowLeft className="h-4 w-4" />
            {t("backToSearch")}
          </Link>
        </Button>
      </div>

      <CampgroundHeroGallery
        name={campground.name}
        urls={heroPhotos.urls}
        usedPlaceholder={heroPhotos.usedPlaceholder}
      />

      <div className="mt-5 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1.5">
          <h1 className="text-3xl font-bold tracking-tight md:text-4xl">
            {campground.name}
          </h1>
          <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <MapPin className="h-4 w-4 shrink-0" />
            <span>
              {campground.address
                ? `${campground.address}, ${locationLine}`
                : locationLine}
            </span>
          </div>
          {statsResult.success ? (
            <RatingSummary
              averageRating={reviewStats?.averageRating ?? null}
              reviewCount={reviewStats?.reviewCount ?? 0}
              showNone
              size="md"
            />
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!canModerate ? (
            <MessageParkButton
              href={routes.profileMessageCompose({
                campgroundId: campground.id,
              })}
              label={t("messageParkCta")}
              signedIn={user != null}
              signInHref={routes.auth({
                redirect: routes.profileMessageCompose({
                  campgroundId: campground.id,
                }),
              })}
            />
          ) : null}
          <BookmarkToggle
            campgroundId={campground.id}
            initialBookmarked={user ? bookmarked : null}
            stateUnknown={user != null && bookmarked == null}
            returnTo={detailReturnTo}
          />
        </div>
      </div>

      <div className="mt-8 grid min-w-0 gap-8 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <div className="order-2 min-w-0 space-y-8 lg:order-1">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle>{tc("details")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="whitespace-pre-wrap leading-relaxed">
                {campground.description || t("noDescription")}
              </p>
              <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
                {safeWebsite ? (
                  <a
                    href={safeWebsite}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-link hover:underline break-all"
                  >
                    {websiteLabel}
                  </a>
                ) : null}
                {campground.phone ? <p>{campground.phone}</p> : null}
                {sites != null ? (
                  <p className="text-muted-foreground">
                    {tSites("electricityAmps.summaryLabel")}:{" "}
                    {campgroundAmpsList != null
                      ? campgroundAmpsList
                      : tSites("electricityAmps.none")}
                  </p>
                ) : null}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle>{tAmenities("plural")}</CardTitle>
            </CardHeader>
            <CardContent>
              {amenities == null ? (
                <p className="text-sm text-destructive">{t("amenitiesLoadError")}</p>
              ) : amenities.length === 0 ? (
                <p className="text-sm text-muted-foreground italic">
                  {tAmenities("noResult")}
                </p>
              ) : (
                <div className="space-y-4">
                  {groupedAmenities.map(({ category, categoryLabel, items }) => (
                    <div key={category}>
                      <h4 className="mb-2 text-sm font-medium text-muted-foreground">
                        {categoryLabel}
                      </h4>
                      <div className="flex flex-wrap gap-2">
                        {items.map((amenity) => (
                          <Badge
                            key={amenity.id}
                            variant="secondary"
                            className="text-sm px-3 py-1"
                          >
                            {translateCode(tAmenities, "codes", amenity.code)}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {hasValidCampgroundLocation(campground.location) ? (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle>{t("mapHeading")}</CardTitle>
              </CardHeader>
              <CardContent>
                <CampgroundLocationMapDynamic campground={mapCampground} />
              </CardContent>
            </Card>
          ) : null}

          <section
            id="sites"
            tabIndex={-1}
            className="scroll-mt-4 space-y-4 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <h2 className="text-xl font-semibold tracking-tight">
              {t("sitesHeading")}
            </h2>
            {seasonalBrowse && selectedSeason ? (
              <div className="rounded-md border border-border bg-muted/40 p-3 text-sm">
                <p className="font-medium">
                  {t("seasonalStayHeading", { name: selectedSeason.seasonName })}
                </p>
                <p className="text-muted-foreground">
                  {t("seasonalStayDates", {
                    start: formatStayNight(selectedSeason.startDate),
                    end: formatStayNight(selectedSeason.endDate),
                  })}
                </p>
                {selectedSeason.seasonalRate != null ? (
                  <p>
                    {t("seasonalStayRate", {
                      price:
                        formatGuestBrowsePrice(
                          selectedSeason.seasonalRate,
                          locale,
                          campground.priceCurrency,
                          displayCurrency.currency,
                          displayCurrency.rates,
                          { fractionDigits: 2 },
                        ) ?? "",
                    })}
                  </p>
                ) : null}
              </div>
            ) : null}
            <div className="mt-2 empty:hidden">
              <PaymentCurrencyNote listingCurrency={campground.priceCurrency} />
            </div>
            {seasonalBrowse && !selectedSeason ? (
              <p className="text-sm text-muted-foreground">
                {t("seasonalStayEmpty")}
              </p>
            ) : null}
            {petsFilterActive && !petEligibilityKnown ? (
              <p className="text-sm text-destructive">{t("amenitiesLoadError")}</p>
            ) : null}
            {sites == null ? (
              <p className="text-sm text-destructive">{t("sitesLoadError")}</p>
            ) : sites.length === 0 &&
              allSites != null &&
              allSites.length > 0 &&
              (guestsFilterActive ||
                (petsFilterActive && petEligibilityKnown)) ? (
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground">
                  {guestsFilterActive && petsFilterActive && petEligibilityKnown
                    ? t("sitesFilteredEmptyBoth", {
                        guests: guestsFilter,
                        pets: petsFilter,
                      })
                    : petsFilterActive && petEligibilityKnown
                      ? t("sitesFilteredEmptyPets", { pets: petsFilter })
                      : t("sitesFilteredEmpty", { guests: guestsFilter ?? 0 })}
                </p>
                <Button asChild size="sm" variant="outline">
                  <Link
                    href={routes.campgroundDetail(campground.id, {
                      checkIn: stayQuery.checkIn,
                      lastNight: stayQuery.lastNight,
                      rigUnit: primaryRigUnit,
                    })}
                  >
                    {guestsFilterActive && petsFilterActive
                      ? t("sitesFilteredEmptyClearBoth")
                      : petsFilterActive
                        ? t("sitesFilteredEmptyClearPets")
                        : t("sitesFilteredEmptyClear")}
                  </Link>
                </Button>
              </div>
            ) : sites.length === 0 ? (
              <p className="text-sm text-muted-foreground italic">
                {tSites("noResult")}
              </p>
            ) : (
              <div className="space-y-3">
                {petsFilterActive && !petFeesKnown ? (
                  <p className="text-sm text-destructive">{t("petFeesLoadError")}</p>
                ) : null}
                {sitesCapacityFiltered &&
                guestsFilterActive &&
                petsFilterActive &&
                petEligibilityKnown ? (
                  <p className="text-sm text-muted-foreground">
                    {t("sitesFilteredShowingBoth", {
                      shown: sites.length,
                      total: allSites!.length,
                      guests: guestsFilter,
                      pets: petsFilter,
                    })}
                  </p>
                ) : sitesCapacityFiltered && guestsFilterActive ? (
                  <p className="text-sm text-muted-foreground">
                    {t("sitesFilteredShowing", {
                      shown: sites.length,
                      total: allSites!.length,
                      guests: guestsFilter,
                    })}
                  </p>
                ) : sitesCapacityFiltered &&
                  petsFilterActive &&
                  petEligibilityKnown ? (
                  <p className="text-sm text-muted-foreground">
                    {t("sitesFilteredShowingPets", {
                      shown: sites.length,
                      total: allSites!.length,
                      pets: petsFilter,
                    })}
                  </p>
                ) : null}
                <div className="grid gap-4 sm:grid-cols-2">
                  {sites.map((site) => {
                    const guestPhotos = normalizeSitePhotoUrls(site.photos);
                    const chips = [
                      translateCode(tSites, "types", site.site_type_code),
                    ];
                    const amps = formatElectricityAmpsWithLabels(
                      site.electricity_amps,
                      electricityAmpLabel,
                    );
                    if (amps != null) chips.push(amps);
                    const rigDisplay = formatRigLength(site.max_rig_length, {
                      labels: { ft: tUnits("ft"), m: tUnits("m") },
                      locale,
                      primaryUnit: primaryRigUnit,
                    });
                    if (rigDisplay) chips.push(rigDisplay);
                    chips.push(
                      t("siteGuestsChip", { count: site.max_guests }),
                    );
                    return (
                      <CampgroundSiteCard
                        key={site.id}
                        name={site.name}
                        description={site.description || null}
                        photoUrl={guestPhotos[0] ?? null}
                        photoAlt={t("sitePhotoAlt", { name: site.name })}
                        noPhotoLabel={t("siteNoPhoto")}
                        chips={chips}
                        priceLabel={formatGuestBrowsePrice(
                          seasonalBrowse
                            ? (seasonalSiteById.get(site.id)?.seasonalRate ??
                              null)
                            : siteNightlyPrice(site),
                          locale,
                          campground.priceCurrency,
                          displayCurrency.currency,
                          displayCurrency.rates,
                          { fractionDigits: 2 },
                        )}
                        priceCaption={
                          seasonalBrowse
                            ? t("siteSeasonPriceCaption")
                            : t("sitePriceCaption")
                        }
                        minStayLabel={
                          seasonalBrowse && selectedSeason
                            ? t("siteSeasonDates", {
                                start: formatStayNight(selectedSeason.startDate),
                                end: formatStayNight(selectedSeason.endDate),
                              })
                            : t("siteMinStay", {
                                count: site.min_stay_nights,
                              })
                        }
                        bookHref={routes.campgroundSiteBook(
                          campground.id,
                          site.id,
                          seasonalBrowse
                            ? {
                                ...stayQuery,
                                stayType: "seasonal",
                                seasonId: selectedSeason?.seasonId,
                              }
                            : stayQuery,
                        )}
                        bookLabel={t("bookSite")}
                        bookingEnabled={bookingEnabled}
                        unavailableLabel={t("bookSiteUnavailable")}
                      />
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          <Card>
            <CardHeader>
              <CardTitle>{t("reviewsHeading")}</CardTitle>
            </CardHeader>
            <CardContent>
              <CampgroundReviewsClient
                campgroundId={campground.id}
                reviews={reviews}
                reviewsHasMore={reviewsHasMore}
                reviewsNextCursor={reviewsNextCursor}
                reviewsLoadError={!reviewsResult.success}
                reviewableBookings={reviewableBookings}
                myReviews={myReviews}
                signedIn={Boolean(user)}
                signInHref={signInHref}
                canModerate={canModerate}
                canOwnerReply={canOwnerReply}
                flaggedReviewIds={flaggedReviewIds}
              />
            </CardContent>
          </Card>
        </div>

        <aside className="order-1 min-w-0 lg:order-2 lg:sticky lg:top-4">
          <CampgroundStayPanel
            title={t("stayPanelTitle")}
            lines={stayLines}
            emptyStay={
              seasonalBrowse ? t("seasonalStayPanelEmpty") : t("stayPanelEmpty")
            }
            startingLabel={
              startingPriceLabel ? t("stayPanelStarting") : null
            }
            startingValue={startingPriceLabel}
            startingCaption={
              startingPriceLabel
                ? seasonalBrowse
                  ? t("siteSeasonPriceCaption")
                  : t("sitePriceCaption")
                : null
            }
            noPriceLabel={stayPanelNoPriceLabel}
            ctaLabel={t("stayPanelSeeSites")}
            ctaHref="#sites"
          />
          <div className="mt-2 empty:hidden">
            <PaymentCurrencyNote listingCurrency={campground.priceCurrency} />
          </div>
        </aside>
      </div>
    </div>
  );
}

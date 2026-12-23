import BookmarkToggle from "@/components/bookmarks/BookmarkToggle";
import CampgroundReviewsClient from "@/components/campground/CampgroundReviewsClient";
import RatingSummary from "@/components/campground/RatingSummary";
import { BackHeader } from "@/components/layout/back-header";
import FormattedRigLength from "@/components/rig-length/FormattedRigLength";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { isCampgroundBookmarked } from "@/data/bookmarks/is-campground-bookmarked";
import { getAmenitiesForCampground } from "@/data/campgrounds/get-campground-amenities";
import { getCampgroundById } from "@/data/campgrounds/get-campground";
import { getCampgroundAgeBands } from "@/data/campgrounds/get-campground-age-bands";
import { getCampgroundPetFees } from "@/data/campgrounds/get-campground-pet-fees";
import { getSitesOfCampground } from "@/data/campgrounds/get-campground-sites";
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
import { formatCampgroundPricePerNight } from "@/lib/campground-price";
import { parseSearchStayDates } from "@/lib/campground-search";
import { formatCampgroundLocation } from "@/lib/format-campground-location";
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
import { parseRigLengthUnit } from "@/lib/site-rig-length";
import { translateCode } from "@/lib/translate-code";
import { MapPin } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Image from "next/image";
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
  ] = await Promise.all([
    getCampgroundById(id),
    getSitesOfCampground(id),
    getAmenitiesForCampground(id),
    getCampgroundReviewStats(id),
    reviewsPromise,
    reviewablePromise,
    getCampgroundAgeBands(id),
    getCampgroundPetFees(id),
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
  });

  const t = await getTranslations(PAGE_NAMESPACE);
  const tc = await getTranslations("common");
  const tCampgrounds = await getTranslations("campgrounds");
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
  const sites =
    allSites == null
      ? null
      : allSites.filter((site) => {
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

  const locationLine = formatCampgroundLocation(
    campground.city,
    campground.province,
    campground.country,
  );

  return (
    <div className="h-full overflow-auto">
      <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
        <BackHeader
          title={campground.name}
          description={locationLine}
          backTo={routes.home()}
          leftContent={
            <div className="space-y-1.5">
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
          }
          rightContent={
            <BookmarkToggle
              campgroundId={campground.id}
              initialBookmarked={user ? bookmarked : null}
              stateUnknown={user != null && bookmarked == null}
              returnTo={detailReturnTo}
            />
          }
        />

        <div className="space-y-10">
          {campground.coverPhoto ? (
            <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-muted">
              <Image
                src={campground.coverPhoto}
                alt={campground.name}
                fill
                className="object-cover"
                sizes="(max-width: 1280px) 100vw, 1280px"
                priority
              />
            </div>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle>{tc("details")}</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-8 lg:gap-10">
                <div className="space-y-6">
                  <div>
                    <h3 className="text-sm font-medium text-muted-foreground mb-1">
                      {tCampgrounds("form.descriptionLabel")}
                    </h3>
                    <p className="whitespace-pre-wrap leading-relaxed">
                      {campground.description || t("noDescription")}
                    </p>
                  </div>

                  {safeWebsite ? (
                    <div>
                      <h3 className="text-sm font-medium text-muted-foreground mb-1">
                        {tCampgrounds("form.websiteLabel")}
                      </h3>
                      <a
                        href={safeWebsite}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary hover:underline break-all"
                      >
                        {websiteLabel}
                      </a>
                    </div>
                  ) : null}

                  {campground.phone ? (
                    <div>
                      <h3 className="text-sm font-medium text-muted-foreground mb-1">
                        {tCampgrounds("form.phoneLabel")}
                      </h3>
                      <p>{campground.phone}</p>
                    </div>
                  ) : null}
                </div>

                <div className="space-y-6">
                  <div>
                    <h3 className="text-sm font-medium text-muted-foreground mb-1">
                      {tCampgrounds("form.addressLabel")}
                    </h3>
                    <p>{campground.address}</p>
                  </div>

                  <div className="grid grid-cols-2 gap-6">
                    <div>
                      <h3 className="text-sm font-medium text-muted-foreground mb-1">
                        {tCampgrounds("form.cityLabel")}
                      </h3>
                      <p>{campground.city}</p>
                    </div>
                    <div>
                      <h3 className="text-sm font-medium text-muted-foreground mb-1">
                        {tCampgrounds("form.provinceLabel")}
                      </h3>
                      <p>{campground.province}</p>
                    </div>
                  </div>

                  <div>
                    <h3 className="text-sm font-medium text-muted-foreground mb-1">
                      {tCampgrounds("form.countryLabel")}
                    </h3>
                    <p>{campground.country}</p>
                  </div>

                  {sites != null ? (
                    <div>
                      <h3 className="text-sm font-medium text-muted-foreground mb-1">
                        {tSites("electricityAmps.summaryLabel")}
                      </h3>
                      <p>
                        {campgroundAmpsList != null
                          ? campgroundAmpsList
                          : tSites("electricityAmps.none")}
                      </p>
                    </div>
                  ) : null}
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{tAmenities("plural")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-8 pt-2">
              {amenities == null ? (
                <p className="text-sm text-destructive">{t("amenitiesLoadError")}</p>
              ) : amenities.length === 0 ? (
                <p className="text-sm text-muted-foreground italic">
                  {tAmenities("noResult")}
                </p>
              ) : (
                <div className="space-y-6">
                  {groupedAmenities.map(({ category, categoryLabel, items }) => (
                    <div key={category} className="pb-2">
                      <h4 className="font-medium text-base mb-2.5 border-b pb-1 border-muted">
                        {categoryLabel}
                      </h4>
                      <div className="flex flex-wrap gap-2.5">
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

          <Card>
            <CardHeader>
              <CardTitle>{t("sitesHeading")}</CardTitle>
            </CardHeader>
            <CardContent>
              {petsFilterActive && !petEligibilityKnown ? (
                <p className="mb-3 text-sm text-destructive">
                  {t("amenitiesLoadError")}
                </p>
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
                    <p className="text-sm text-destructive">
                      {t("petFeesLoadError")}
                    </p>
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
                <div className="rounded-md border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{tSites("form.nameLabel")}</TableHead>
                        <TableHead>
                          {tSites("form.descriptionLabel")}
                        </TableHead>
                        <TableHead>{tSites("form.siteTypeLabel")}</TableHead>
                        <TableHead>
                          {tSites("form.electricityAmpsLabel")}
                        </TableHead>
                        <TableHead>
                          {tSites("form.maxRigLengthLabel")}
                        </TableHead>
                        <TableHead>
                          {tSites("form.pricePerNightLabel")}
                        </TableHead>
                        <TableHead>
                          {tSites("form.minStayNightLabel")}
                        </TableHead>
                        <TableHead>
                          {tSites("form.maxGuestsLabel")}
                        </TableHead>
                        <TableHead className="w-[1%] whitespace-nowrap">
                          <span className="sr-only">{t("bookSite")}</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {sites.map((site) => {
                        const guestPhotos = normalizeSitePhotoUrls(site.photos);
                        return (
                        <TableRow key={site.id}>
                          <TableCell className="font-medium">
                            <div className="space-y-2">
                              <span>{site.name}</span>
                              {guestPhotos.length > 0 ? (
                                <div className="flex flex-wrap gap-1.5">
                                  {guestPhotos.slice(0, 4).map((url) => (
                                    <div
                                      key={url}
                                      className="relative h-12 w-16 overflow-hidden rounded bg-muted"
                                    >
                                      <Image
                                        src={url}
                                        alt={t("sitePhotoAlt", {
                                          name: site.name,
                                        })}
                                        fill
                                        className="object-cover"
                                        sizes="64px"
                                      />
                                    </div>
                                  ))}
                                </div>
                              ) : null}
                            </div>
                          </TableCell>
                          <TableCell>{site.description}</TableCell>
                          <TableCell>
                            {translateCode(
                              tSites,
                              "types",
                              site.site_type_code,
                            )}
                          </TableCell>
                          <TableCell>
                            {(() => {
                              const amps = formatElectricityAmpsWithLabels(
                                site.electricity_amps,
                                electricityAmpLabel,
                              );
                              return amps != null
                                ? amps
                                : tSites("electricityAmps.none");
                            })()}
                          </TableCell>
                          <TableCell>
                            <FormattedRigLength
                              feet={site.max_rig_length}
                              primaryUnit={primaryRigUnit}
                            />
                          </TableCell>
                          <TableCell>
                            {formatCampgroundPricePerNight(
                              petFeesKnown
                                ? nightlyPriceWithPetFee(
                                    siteEffectiveNightlyPrice(
                                      Number(site.price_per_night),
                                      site.pricing_rules ?? {},
                                      stay?.checkIn ?? null,
                                      stay?.checkOut ?? null,
                                      stayQuery.guests,
                                      partyPriceContext,
                                    ) ?? Number(site.price_per_night),
                                    petsFilter,
                                    petFees,
                                    stay?.nights,
                                  )
                                : (siteEffectiveNightlyPrice(
                                    Number(site.price_per_night),
                                    site.pricing_rules ?? {},
                                    stay?.checkIn ?? null,
                                    stay?.checkOut ?? null,
                                    stayQuery.guests,
                                    partyPriceContext,
                                  ) ?? Number(site.price_per_night)),
                              locale,
                              campground.priceCurrency,
                              { fractionDigits: 2 },
                            )}
                          </TableCell>
                          <TableCell>{site.min_stay_nights}</TableCell>
                          <TableCell>{site.max_guests}</TableCell>
                          <TableCell>
                            {bookingEnabled ? (
                              <Button asChild size="sm" variant="outline">
                                <Link
                                  href={routes.campgroundSiteBook(
                                    campground.id,
                                    site.id,
                                    stayQuery,
                                  )}
                                >
                                  {t("bookSite")}
                                </Link>
                              </Button>
                            ) : (
                              <span
                                className="text-xs text-muted-foreground"
                                title={t("bookSiteUnavailable")}
                              >
                                {t("bookSiteUnavailable")}
                              </span>
                            )}
                          </TableCell>
                        </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

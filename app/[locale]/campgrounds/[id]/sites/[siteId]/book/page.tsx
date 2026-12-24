import BookSiteClient from "@/components/booking/BookSiteClient";
import SeasonalBookClient from "@/components/booking/SeasonalBookClient";
import { getCampgroundGuestSeasonal } from "@/data/campgrounds/get-campground-guest-seasonal";
import { BackHeader } from "@/components/layout/back-header";
import { getMyLivePendingHoldForSite } from "@/data/bookings/get-my-live-pending-hold";
import { getAmenitiesForCampground } from "@/data/campgrounds/get-campground-amenities";
import { getCampgroundAgeBands } from "@/data/campgrounds/get-campground-age-bands";
import { getCampgroundById } from "@/data/campgrounds/get-campground";
import { getCampgroundPetFees } from "@/data/campgrounds/get-campground-pet-fees";
import { getCampgroundBookingTerms } from "@/data/campgrounds/get-campground-booking-terms";
import { getBookingPaymentSnapshot } from "@/data/bookings/get-booking-payment-snapshot";
import { getSiteOfCampground } from "@/data/campgrounds/get-campground-sites";
import { amenityCodeCanonicalKey } from "@/lib/guest-amenity-codes";
import { DEFAULT_CAMPGROUND_PET_FEES } from "@/lib/pet-fees";
import { parseBookStayQuery } from "@/lib/bookings/book-query";
import { readServerNowMs } from "@/lib/bookings/server-now";
import { isSimulatedPaymentsEnabled } from "@/lib/bookings/simulated-pay";
import { resolveCampgroundPriceCurrency } from "@/lib/campground-price";
import { isUuid } from "@/lib/is-uuid";
import { bilingualAlternates } from "@/lib/locale-alternates";
import { normalizeSitePhotoUrls } from "@/lib/park-media";
import { routes } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { getTranslations } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { notFound } from "next/navigation";

const PAGE_NAMESPACE = "campgrounds.BookSitePage" as const;

type PageProps = {
  params: Promise<{ locale: string; id: string; siteId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

export async function generateMetadata({ params }: PageProps) {
  const { id, siteId } = await params;
  const t = await getTranslations(PAGE_NAMESPACE);

  if (!isUuid(id) || !isUuid(siteId)) {
    return {
      title: t("meta.titleFallback"),
      description: t("meta.descriptionFallback"),
    };
  }

  const [campground, site] = await Promise.all([
    getCampgroundById(id),
    getSiteOfCampground(siteId),
  ]);

  if (!campground.success || !site.success) {
    return {
      title: t("meta.titleFallback"),
      description: t("meta.descriptionFallback"),
    };
  }

  return {
    title: t("meta.title", {
      site: site.data.name,
      campground: campground.data.name,
    }),
    description: t("meta.description", {
      site: site.data.name,
      campground: campground.data.name,
    }),
    alternates: await bilingualAlternates(
      routes.campgroundSiteBook(id, siteId),
    ),
  };
}

export default async function BookSitePage({ params, searchParams }: PageProps) {
  const { locale, id: campgroundId, siteId } = await params;
  const search = await searchParams;
  const stayQuery = parseBookStayQuery(search);
  const t = await getTranslations(PAGE_NAMESPACE);

  if (!isUuid(campgroundId) || !isUuid(siteId)) {
    notFound();
  }

  const bookHref = routes.campgroundSiteBook(campgroundId, siteId, stayQuery);

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    // Defense in depth: middleware usually sets ?redirect= first; keep stay query.
    return redirect({
      href: routes.auth({ redirect: bookHref }),
      locale,
    });
  }

  const [campgroundResult, siteResult, ageBandsResult, petFeesResult, amenitiesResult] =
    await Promise.all([
      getCampgroundById(campgroundId),
      getSiteOfCampground(siteId),
      getCampgroundAgeBands(campgroundId),
      getCampgroundPetFees(campgroundId),
      getAmenitiesForCampground(campgroundId),
    ]);

  if (!campgroundResult.success || !siteResult.success) {
    notFound();
  }

  const campground = campgroundResult.data;
  const site = siteResult.data;

  // getSiteOfCampground does not filter by campground — verify membership.
  const membership = await supabase
    .from("sites")
    .select("id")
    .eq("id", siteId)
    .eq("campground_id", campgroundId)
    .maybeSingle();

  if (membership.error || !membership.data) {
    notFound();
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
  if (!amenitiesResult.success) {
    console.error(
      "amenities load failed",
      amenitiesResult.errorCode,
      amenitiesResult.details,
    );
  }

  const currency = resolveCampgroundPriceCurrency(campground.priceCurrency);
  const petFeesKnown = petFeesResult.success;
  const petFees = petFeesKnown
    ? petFeesResult.data
    : DEFAULT_CAMPGROUND_PET_FEES;
  // max_pets = 0 is known from the site row even if amenities failed.
  const petRulesUnavailable =
    !amenitiesResult.success && site.max_pets !== 0;
  const petFriendly =
    amenitiesResult.success &&
    amenitiesResult.data.some(
      (amenity) => amenityCodeCanonicalKey(amenity.code) === "PET_FRIENDLY",
    );

  const simulatedPaymentsEnabled = isSimulatedPaymentsEnabled();
  const pendingHold = await getMyLivePendingHoldForSite(user.id, siteId);
  const initialHold =
    pendingHold.success && pendingHold.data ? pendingHold.data : null;
  const termsResult = await getCampgroundBookingTerms(campgroundId);
  const bookingTerms = termsResult.success ? termsResult.data : null;
  const paymentResult = initialHold
    ? await getBookingPaymentSnapshot(initialHold.id)
    : null;
  const initialPayment =
    paymentResult && paymentResult.success ? paymentResult.data : null;

  const seasonalHold =
    initialHold?.stay_type === "seasonal" && initialHold.season_id
      ? initialHold
      : null;
  const wantsSeasonal =
    stayQuery.stayType === "seasonal" ||
    site.stay_mode === "seasonal" ||
    seasonalHold != null;

  if (wantsSeasonal) {
    if (site.stay_mode === "nightly") {
      notFound();
    }
    const seasonalResult = await getCampgroundGuestSeasonal(campgroundId);
    const seasons = seasonalResult.success ? seasonalResult.data : [];
    const seasonId = stayQuery.seasonId ?? seasonalHold?.season_id ?? null;
    const season =
      (seasonId
        ? seasons.find((item) => item.seasonId === seasonId)
        : seasons.find((item) =>
            item.sites.some((row) => row.siteId === siteId && row.available),
          )) ?? null;
    const seasonalSite = season?.sites.find((row) => row.siteId === siteId);
    if (!season || !seasonalSite) {
      notFound();
    }
    const matchingHold =
      seasonalHold?.season_id === season.seasonId ? seasonalHold : null;
    // An unavailable site can still resume its own live hold for this season.
    if (!seasonalSite.available && matchingHold == null) {
      notFound();
    }

    return (
      <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
        <BackHeader
          title={t("pageHeader.title", { site: site.name })}
          description={t("pageHeader.description", {
            campground: campground.name,
          })}
          backTo={routes.campgroundDetail(campgroundId, {
            stayType: "seasonal",
            seasonId: season.seasonId,
          })}
        />
        <SeasonalBookClient
          campgroundId={campgroundId}
          siteId={siteId}
          siteName={site.name}
          seasonId={season.seasonId}
          seasonName={season.seasonName}
          startDate={season.startDate}
          endDate={season.endDate}
          seasonalRate={seasonalSite.seasonalRate}
          currency={currency}
          initialHold={matchingHold}
          initialStay={stayQuery}
          maxGuests={site.max_guests}
          serverNowMs={readServerNowMs()}
          simulatedPaymentsEnabled={simulatedPaymentsEnabled}
          bookingTerms={bookingTerms}
          initialPayment={initialPayment}
        />
      </div>
    );
  }

  if (site.stay_mode === "seasonal") {
    notFound();
  }

  return (
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title", { site: site.name })}
        description={t("pageHeader.description", {
          campground: campground.name,
        })}
        backTo={routes.campgroundDetail(campgroundId, stayQuery)}
      />

      <BookSiteClient
        campgroundId={campgroundId}
        campgroundName={campground.name}
        siteId={siteId}
        siteName={site.name}
        sitePhotoUrl={normalizeSitePhotoUrls(site.photos)[0] ?? null}
        pricePerNight={Number(site.price_per_night)}
        pricingRules={site.pricing_rules}
        minStayNights={site.min_stay_nights}
        maxGuests={site.max_guests}
        maxPets={site.max_pets ?? null}
        petFriendly={petFriendly}
        petRulesUnavailable={petRulesUnavailable}
        petFeesLoadFailed={!petFeesKnown}
        petFeeAmount={petFees.petFeeAmount}
        petFeeMode={petFees.petFeeMode}
        currency={currency}
        initialHold={initialHold}
        serverNowMs={readServerNowMs()}
        initialStay={stayQuery}
        ageBands={ageBandsResult.success ? ageBandsResult.data : []}
        simulatedPaymentsEnabled={simulatedPaymentsEnabled}
        bookingTerms={bookingTerms}
        initialPayment={initialPayment}
      />
    </div>
  );
}

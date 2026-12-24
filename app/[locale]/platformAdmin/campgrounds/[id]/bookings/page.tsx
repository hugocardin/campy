import { BackHeader } from "@/components/layout/back-header";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { listCampgroundBookings } from "@/data/bookings/list-campground-bookings";
import { listCampgroundBookingSiteMoves } from "@/data/bookings/booking-site-moves";
import { Link, redirect } from "@/i18n/navigation";
import { readServerNowMs } from "@/lib/bookings/server-now";
import {
  PARK_OPS_BOOKING_QUERY_ARRIVALS,
  PARK_OPS_BOOKING_QUERY_SECTION,
  parkOpsTodayIsoDate,
  resolveParkOpsBookingFilters,
} from "@/lib/park-ops-bookings";
import { resolveParkTimeZone } from "@/lib/park-timezone";
import { generatePageMetadata } from "@/lib/page-metadata";
import { routes } from "@/lib/routes";
import { getLocale, getTranslations } from "next-intl/server";
import ParkBookingsReadout from "./ParkBookingsReadout";

const PAGE_NAMESPACE = "campgrounds.AdminCampgroundBookingsPage" as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return generatePageMetadata(
    PAGE_NAMESPACE,
    routes.platformAdmin.campgroundBookings(id),
  );
}

type BookingsSearchParams = Record<string, string | string[] | undefined>;

export default async function CampgroundBookingsPage({
  params: paramsPromise,
  searchParams: searchParamsPromise,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<BookingsSearchParams>;
}) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const locale = await getLocale();
  const params = await paramsPromise;
  const searchParams = await searchParamsPromise;

  const campgroundResult = await getCampgroundAdminById(params.id);
  if (!campgroundResult.success) {
    return redirect({
      href: routes.platformAdmin.campgrounds(),
      locale,
    });
  }

  const campground = campgroundResult.data;
  const timeZone = resolveParkTimeZone(campground.timezone);
  const nowMs = await readServerNowMs();
  const today = parkOpsTodayIsoDate(timeZone, new Date(nowMs));
  const filters = resolveParkOpsBookingFilters({
    section: searchParams[PARK_OPS_BOOKING_QUERY_SECTION],
    arrivals: searchParams[PARK_OPS_BOOKING_QUERY_ARRIVALS],
  });

  const [bookingsResult, movesResult] = await Promise.all([
    listCampgroundBookings(params.id),
    listCampgroundBookingSiteMoves(params.id),
  ]);

  return (
    <div className="space-y-6">
      <BackHeader
        heading="h2"
        title={t("pageHeader.title", { name: campground.name })}
        description={t("pageHeader.description", { timeZone })}
      />

      {!bookingsResult.success ? (
        <div className="space-y-3">
          <p className="text-destructive">{t("loadError")}</p>
          <Link
            href={routes.platformAdmin.campgroundView(params.id)}
            className="text-sm underline underline-offset-2"
          >
            {t("loadErrorBack")}
          </Link>
        </div>
      ) : (
        <ParkBookingsReadout
          campgroundId={params.id}
          currency={campground.currency}
          locale={locale}
          bookings={bookingsResult.data}
          nowMs={nowMs}
          today={today}
          timeZone={timeZone}
          section={filters.section}
          arrivals={filters.arrivals}
          moves={movesResult.success ? movesResult.data : []}
        />
      )}
    </div>
  );
}

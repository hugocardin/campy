import { BackHeader } from "@/components/layout/back-header";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { getSitesOfCampground } from "@/data/campgrounds/get-campground-sites";
import { listCampgroundBookings } from "@/data/bookings/list-campground-bookings";
import { liveRenewalHoldIds } from "@/data/bookings/live-renewal-hold-ids";
import { readServerNowMs } from "@/lib/bookings/server-now";
import { parkOpsTodayIsoDate } from "@/lib/park-ops-bookings";
import { resolveParkTimeZone } from "@/lib/park-timezone";
import { getAvailabilityBlocksForCampground } from "@/data/sites/get-site-availability-blocks";
import { Link, redirect } from "@/i18n/navigation";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/page-metadata";
import { getLocale, getTranslations } from "next-intl/server";
import CampgroundAvailabilityClient from "./CampgroundAvailabilityClient";

const PAGE_NAMESPACE = "sites.AdminCampgroundAvailabilityPage" as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return generatePageMetadata(PAGE_NAMESPACE, routes.platformAdmin.campgroundAvailability(id));
}

export default async function CampgroundAvailabilityPage({
  params: paramsPromise,
}: {
  params: Promise<{ id: string }>;
}) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const locale = await getLocale();
  const tb = await getTranslations("sites.availability.bulk");
  const params = await paramsPromise;

  const campgroundResult = await getCampgroundAdminById(params.id);
  if (!campgroundResult.success) {
    return redirect({
      href: routes.platformAdmin.campgrounds(),
      locale,
    });
  }

  const [sitesResult, blocksResult, bookingsResult] = await Promise.all([
    getSitesOfCampground(params.id),
    getAvailabilityBlocksForCampground(params.id),
    listCampgroundBookings(params.id),
  ]);

  const campground = campgroundResult.data;
  const nowMs = readServerNowMs();
  const parkToday = parkOpsTodayIsoDate(
    resolveParkTimeZone(campground.timezone),
    new Date(nowMs),
  );

  const renewalHoldIds = bookingsResult.success
    ? bookingsResult.data
        .filter((booking) => booking.status === "renewal_hold")
        .map((booking) => booking.id)
    : [];
  const liveRenewalsResult = bookingsResult.success
    ? await liveRenewalHoldIds(params.id, renewalHoldIds, parkToday)
    : null;
  const staysUnavailable =
    !bookingsResult.success ||
    (liveRenewalsResult != null && !liveRenewalsResult.success);
  const liveRenewalIds =
    liveRenewalsResult?.success === true ? liveRenewalsResult.data : null;

  if (!sitesResult.success || !blocksResult.success) {
    return (
      <div className="space-y-6">
        <BackHeader
          heading="h2"
          title={t("pageHeader.title", { name: campground.name })}
          description={t("pageHeader.description")}
        />
        <p className="text-destructive">{tb("loadError")}</p>
        <Link
          href={routes.platformAdmin.campgroundView(params.id)}
          className="text-sm underline underline-offset-2"
        >
          {tb("loadErrorBack")}
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <BackHeader
        heading="h2"
        title={t("pageHeader.title", { name: campground.name })}
        description={t("pageHeader.description")}
      />

      <CampgroundAvailabilityClient
        campgroundId={params.id}
        sites={sitesResult.data.map((site) => ({
          id: site.id,
          name: site.name,
        }))}
        blocks={blocksResult.data.blocks}
        listFloor={blocksResult.data.listFloor}
        sameDayTurnover={campground.sameDayTurnover}
        staysUnavailable={staysUnavailable}
        stays={
          bookingsResult.success && liveRenewalIds
            ? bookingsResult.data
                .filter((booking) => {
                  if (
                    booking.status !== "pending" &&
                    booking.status !== "confirmed" &&
                    booking.status !== "renewal_hold"
                  ) {
                    return false;
                  }
                  if (
                    booking.status === "pending" &&
                    booking.holdExpiresAt != null &&
                    Date.parse(booking.holdExpiresAt) <= nowMs
                  ) {
                    return false;
                  }
                  if (
                    booking.status === "renewal_hold" &&
                    !liveRenewalIds.has(booking.id)
                  ) {
                    return false;
                  }
                  return true;
                })
                .map((booking) => ({
                  siteId: booking.siteId,
                  checkIn: booking.checkIn,
                  checkOut: booking.checkOut,
                }))
            : []
        }
      />
    </div>
  );
}

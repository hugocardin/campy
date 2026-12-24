import { Skeleton } from "@/components/ui/skeleton";
import { getCampgroundOccupancy } from "@/data/campgrounds/get-campground-occupancy";
import { getSitesOfCampground } from "@/data/campgrounds/get-campground-sites";
import { getCampgroundHasSharedTurnoverDay } from "@/data/campgrounds/get-campground-shared-turnover";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { resolveOccupancyRangeFromSearchParams } from "@/lib/campground-occupancy";
import { DbErrorCode } from "@/lib/errors";
import { resolveParkTimeZone } from "@/lib/park-timezone";
import { routes } from "@/lib/routes";
import { requireParkOpsSession } from "@/lib/supabase/require-park-ops";
import { generatePageMetadata } from "@/lib/page-metadata";
import { redirect } from "@/i18n/navigation";
import { getLocale } from "next-intl/server";
import { Suspense } from "react";
import CampgroundOverview from "./CampgroundOverview";

const PAGE_NAMESPACE = "campgrounds.AdminCampgroundDetailsPage" as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return generatePageMetadata(PAGE_NAMESPACE, routes.platformAdmin.campgroundView(id));
}

export default async function CampgroundDetailPage({
  params: paramsPromise,
}: {
  params: Promise<{ id: string }>;
}) {
  const locale = await getLocale();
  const params = await paramsPromise;
  // Ownership gated by [id]/layout.tsx; session cached with layout lookup.
  const auth = await requireParkOpsSession();
  if (!auth.success) {
    return redirect({
      href:
        auth.errorCode === DbErrorCode.DB_SESSION_EXPIRED
          ? routes.auth()
          : routes.home(),
      locale,
    });
  }

  const [campgroundResult, sitesResult, sharedTurnoverResult] = await Promise.all([
    getCampgroundAdminById(params.id),
    getSitesOfCampground(params.id),
    getCampgroundHasSharedTurnoverDay(params.id),
  ]);

  if (!campgroundResult.success || !sitesResult.success) {
    return redirect({
      href: routes.platformAdmin.campgrounds(),
      locale,
    });
  }

  const campground = campgroundResult.data!;
  const isPlatformAdmin = auth.data.isPlatformAdmin;
  const occupancyTimeZone = resolveParkTimeZone(campground.timezone);
  const rangeResult = resolveOccupancyRangeFromSearchParams(
    {},
    { timeZone: occupancyTimeZone },
  );
  const occupancyResult = rangeResult.ok
    ? await getCampgroundOccupancy(params.id, rangeResult, campground.currency)
    : { success: false as const };

  const occupancy = occupancyResult.success ? occupancyResult.data.summary : null;
  const firstNight = rangeResult.ok ? rangeResult.from : "";
  const lastNight = rangeResult.ok ? rangeResult.lastNight : "";

  return (
    <Suspense
      fallback={
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
          </div>
          <Skeleton className="h-50 w-full" />
        </div>
      }
    >
      <CampgroundOverview
        campground={campground}
        siteCount={sitesResult.data.length}
        occupancy={occupancy}
        firstNight={firstNight}
        lastNight={lastNight}
        occupancyError={!occupancyResult.success || !rangeResult.ok}
        allowDelete={isPlatformAdmin}
        allowActivate={isPlatformAdmin}
        sharedTurnoverDay={
          campground.sameDayTurnover === false &&
          sharedTurnoverResult.success &&
          sharedTurnoverResult.data === true
        }
      />
    </Suspense>
  );
}

import { Skeleton } from "@/components/ui/skeleton";
import { getAmenitiesForCampground } from "@/data/campgrounds/get-campground-amenities";
import { getCampgroundPetFeesForParkOps } from "@/data/campgrounds/get-campground-pet-fees";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { DbErrorCode } from "@/lib/errors";
import { routes } from "@/lib/routes";
import { requireParkOpsSession } from "@/lib/supabase/require-park-ops";
import { generatePageMetadata } from "@/lib/page-metadata";
import { redirect } from "@/i18n/navigation";
import { getLocale } from "next-intl/server";
import { Suspense } from "react";
import CampgroundClient from "./CampgroundClient";
import { CampgroundHeader } from "./CampgroundHeader";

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

  const [campgroundResult, amenitiesResult, petFeesResult] = await Promise.all([
    getCampgroundAdminById(params.id),
    getAmenitiesForCampground(params.id),
    getCampgroundPetFeesForParkOps(params.id),
  ]);

  if (
    !campgroundResult.success ||
    !amenitiesResult.success ||
    !petFeesResult.success
  ) {
    return redirect({
      href: routes.platformAdmin.campgrounds(),
      locale,
    });
  }

  const campground = campgroundResult.data!;
  const amenities = amenitiesResult.data!;
  const isPlatformAdmin = auth.data.isPlatformAdmin;

  return (
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <CampgroundHeader
        campground={campground}
        allowDelete={isPlatformAdmin}
        allowActivate={isPlatformAdmin}
      />

      <Suspense
        fallback={
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row gap-4">
              <Skeleton className="h-10 flex-1" />
              <Skeleton className="h-10 w-40" />
            </div>
            <Skeleton className="h-50 w-full" />
          </div>
        }
      >
        <CampgroundClient
          campground={campground}
          amenities={amenities}
          petFees={petFeesResult.data}
          showCommission={isPlatformAdmin}
        />
      </Suspense>
    </div>
  );
}

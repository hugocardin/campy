import { BackHeader } from "@/components/layout/back-header";
import { Skeleton } from "@/components/ui/skeleton";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { getSitesOfCampground } from "@/data/campgrounds/get-campground-sites";
import { getAvailabilityBlocksForCampground } from "@/data/sites/get-site-availability-blocks";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/utils";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import CampgroundAvailabilityClient from "./CampgroundAvailabilityClient";

const PAGE_NAMESPACE = "sites.AdminCampgroundAvailabilityPage" as const;

export const generateMetadata = () => generatePageMetadata(PAGE_NAMESPACE);

export default async function CampgroundAvailabilityPage({
  params: paramsPromise,
}: {
  params: Promise<{ id: string }>;
}) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const params = await paramsPromise;

  const [campgroundResult, sitesResult, blocksResult] = await Promise.all([
    getCampgroundAdminById(params.id),
    getSitesOfCampground(params.id),
    getAvailabilityBlocksForCampground(params.id),
  ]);

  if (
    !campgroundResult.success ||
    !sitesResult.success ||
    !blocksResult.success
  ) {
    redirect(routes.platformAdmin.campgroundView(params.id));
  }

  const campground = campgroundResult.data!;
  const sites = sitesResult.data!;
  const blocks = blocksResult.data!;

  return (
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title", { name: campground.name })}
        description={t("pageHeader.description")}
        backTo={routes.platformAdmin.campgroundView(params.id)}
      />

      <Suspense
        fallback={
          <div className="space-y-6">
            <Skeleton className="h-10 w-full max-w-md" />
            <Skeleton className="h-64 w-full" />
          </div>
        }
      >
        <CampgroundAvailabilityClient
          campgroundId={params.id}
          sites={sites.map((site) => ({ id: site.id, name: site.name }))}
          blocks={blocks}
        />
      </Suspense>
    </div>
  );
}

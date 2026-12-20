import { BackHeader } from "@/components/layout/back-header";
import { Skeleton } from "@/components/ui/skeleton";
import { getAllAmenities } from "@/data/amenities/get-amenities";
import { getSiteOfCampground } from "@/data/campgrounds/get-campground-sites";
import { getAmenitiesForSite } from "@/data/sites/get-site-amenities";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/page-metadata";
import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { Suspense } from "react";
import SiteAmenitiesClient from "./SiteAmenitiesClient";

const PAGE_NAMESPACE = "sites.AdminSiteAmenitiesPage" as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string; siteId: string }>;
}) {
  const { id, siteId } = await params;
  return generatePageMetadata(PAGE_NAMESPACE, routes.platformAdmin.campgroundSiteAmenities(id, siteId));
}

export default async function SiteAmenitiesPage({
  params: paramsPromise,
}: {
  params: Promise<{ id: string; siteId: string }>;
}) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const locale = await getLocale();

  const params = await paramsPromise;

  const [siteResult, currentAmenitiesResult, allAmenitiesResult] =
    await Promise.all([
      getSiteOfCampground(params.siteId),
      getAmenitiesForSite(params.siteId),
      getAllAmenities(),
    ]);

  if (
    !siteResult.success ||
    !currentAmenitiesResult.success ||
    !allAmenitiesResult.success
  ) {
    return redirect({
      href: routes.platformAdmin.campgroundSites(params.id),
      locale,
    });
  }

  const site = siteResult.data!;
  const currentAmenities = currentAmenitiesResult.data!;
  const allAmenities = allAmenitiesResult.data!;

  return (
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title", { name: site.name })}
        description={t("pageHeader.description", {
          description: site.description,
        })}
        backTo={routes.platformAdmin.campgroundSiteView(
          params.id,
          params.siteId,
        )}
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
        <SiteAmenitiesClient
          campgroundId={params.id}
          siteId={params.siteId}
          allAmenities={allAmenities}
          currentAmenities={currentAmenities}
        />
      </Suspense>
    </div>
  );
}

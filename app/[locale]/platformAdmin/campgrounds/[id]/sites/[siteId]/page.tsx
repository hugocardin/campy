import { Skeleton } from "@/components/ui/skeleton";
import { getSiteOfCampground } from "@/data/campgrounds/get-campground-sites";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { getAmenitiesForSite } from "@/data/sites/get-site-amenities";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/page-metadata";
import { redirect } from "@/i18n/navigation";
import { getLocale } from "next-intl/server";
import { Suspense } from "react";
import { SiteHeader } from "./SiteHeader";
import SiteViewClient from "./SiteViewClient";

const PAGE_NAMESPACE = "sites.AdminSiteDetailsPage" as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string; siteId: string }>;
}) {
  const { id, siteId } = await params;
  return generatePageMetadata(PAGE_NAMESPACE, routes.platformAdmin.campgroundSiteView(id, siteId));
}

export default async function SiteViewPage({
  params: paramsPromise,
}: {
  params: Promise<{ id: string; siteId: string }>;
}) {
  const locale = await getLocale();
  const params = await paramsPromise;

  const [campgroundresult, siteResult, amenitiesResult] = await Promise.all([
    getCampgroundAdminById(params.id),
    getSiteOfCampground(params.siteId),
    getAmenitiesForSite(params.siteId),
  ]);

  if (
    !campgroundresult.success ||
    !siteResult.success ||
    !amenitiesResult.success
  ) {
    return redirect({
      href: routes.platformAdmin.campgroundSites(params.id),
      locale,
    });
  }

  const campground = campgroundresult.data!;
  const site = siteResult.data!;
  const amenities = amenitiesResult.data!;

  return (
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <SiteHeader campground={campground} site={site}></SiteHeader>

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
        <SiteViewClient
          campground={campground}
          site={site}
          amenities={amenities}
        />
      </Suspense>
    </div>
  );
}

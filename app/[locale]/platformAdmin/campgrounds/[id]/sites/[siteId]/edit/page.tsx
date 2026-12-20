import { updateSiteAction } from "@/app/actions/site-admin";
import { BackHeader } from "@/components/layout/back-header";
import SiteFormClient from "@/components/site/SiteFormClient";
import { toSiteFormData } from "@/components/site/site-form-utils";
import { Skeleton } from "@/components/ui/skeleton";
import { getSiteOfCampground } from "@/data/campgrounds/get-campground-sites";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { getAllSiteTypes } from "@/data/site-types/get-site-types";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/page-metadata";
import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { Suspense } from "react";

const PAGE_NAMESPACE = "sites.AdminSiteEditPage" as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string; siteId: string }>;
}) {
  const { id, siteId } = await params;
  return generatePageMetadata(PAGE_NAMESPACE, routes.platformAdmin.campgroundSiteEdit(id, siteId));
}

export default async function SiteEditPage({
  params: paramsPromise,
}: {
  params: Promise<{ id: string; siteId: string }>;
}) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const locale = await getLocale();

  const params = await paramsPromise;

  const [campgroundresult, siteResult, siteTypesResult] = await Promise.all([
    getCampgroundAdminById(params.id),
    getSiteOfCampground(params.siteId),
    getAllSiteTypes(),
  ]);

  if (
    !campgroundresult.success ||
    !siteResult.success ||
    !siteTypesResult.success
  ) {
    return redirect({
      href: routes.platformAdmin.campgroundSites(params.id),
      locale,
    });
  }

  const campground = campgroundresult.data!;
  const site = siteResult.data!;
  const siteTypes = siteTypesResult.data!;

  return (
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title", { name: site.name })}
        description={t("pageHeader.description", {
          description: site.description,
        })}
        backTo={routes.platformAdmin.campgroundSiteView(campground.id, site.id)}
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
        <SiteFormClient
          campgroundId={campground.id}
          listingCurrency={campground.currency}
          siteTypes={siteTypes}
          initialData={toSiteFormData(site)}
          onSubmit={updateSiteAction}
        />
      </Suspense>
    </div>
  );
}

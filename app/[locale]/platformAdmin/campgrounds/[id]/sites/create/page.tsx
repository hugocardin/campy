import { createSiteAction } from "@/app/actions/site-admin";
import { BackHeader } from "@/components/layout/back-header";
import SiteFormClient from "@/components/site/SiteFormClient";
import { Skeleton } from "@/components/ui/skeleton";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { getAllSiteTypes } from "@/data/site-types/get-site-types";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/page-metadata";
import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { Suspense } from "react";

const PAGE_NAMESPACE = "sites.AdminSiteCreatePage" as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return generatePageMetadata(PAGE_NAMESPACE, routes.platformAdmin.campgroundSiteCreate(id));
}

export default async function SiteCreatePage({
  params: paramsPromise,
}: {
  params: Promise<{ id: string }>;
}) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const locale = await getLocale();

  const params = await paramsPromise;

  const [campgroundresult, siteTypesResult] = await Promise.all([
    getCampgroundAdminById(params.id),
    getAllSiteTypes(),
  ]);

  if (!campgroundresult.success || !siteTypesResult.success) {
    return redirect({
      href: routes.platformAdmin.campgroundSites(params.id),
      locale,
    });
  }

  const campground = campgroundresult.data!;
  const siteTypes = siteTypesResult.data!;

  return (
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title", { name: campground.name })}
        description={t("pageHeader.description", {
          ownerName: campground.owner_full_name,
          ownerEmail: campground.owner_email,
        })}
        backTo={routes.platformAdmin.campgroundSites(campground.id)}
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
          onSubmit={createSiteAction}
        />
      </Suspense>
    </div>
  );
}

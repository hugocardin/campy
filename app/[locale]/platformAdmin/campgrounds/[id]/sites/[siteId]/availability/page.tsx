import { BackHeader } from "@/components/layout/back-header";
import { Skeleton } from "@/components/ui/skeleton";
import { getSiteOfCampground } from "@/data/campgrounds/get-campground-sites";
import { getAvailabilityBlocksForSite } from "@/data/sites/get-site-availability-blocks";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/page-metadata";
import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { Suspense } from "react";
import SiteAvailabilityClient from "./SiteAvailabilityClient";

const PAGE_NAMESPACE = "sites.AdminSiteAvailabilityPage" as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string; siteId: string }>;
}) {
  const { id, siteId } = await params;
  return generatePageMetadata(PAGE_NAMESPACE, routes.platformAdmin.campgroundSiteAvailability(id, siteId));
}

export default async function SiteAvailabilityPage({
  params: paramsPromise,
}: {
  params: Promise<{ id: string; siteId: string }>;
}) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const locale = await getLocale();

  const params = await paramsPromise;

  const [siteResult, blocksResult] = await Promise.all([
    getSiteOfCampground(params.siteId),
    getAvailabilityBlocksForSite(params.siteId),
  ]);

  if (!siteResult.success || !blocksResult.success) {
    return redirect({
      href: routes.platformAdmin.campgroundSites(params.id),
      locale,
    });
  }

  const site = siteResult.data!;
  const blocks = blocksResult.data!;

  return (
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title", { name: site.name })}
        description={t("pageHeader.description")}
        backTo={routes.platformAdmin.campgroundSiteView(
          params.id,
          params.siteId,
        )}
      />

      <Suspense
        fallback={
          <div className="space-y-6">
            <Skeleton className="h-10 w-full max-w-md" />
            <Skeleton className="h-40 w-full" />
          </div>
        }
      >
        <SiteAvailabilityClient
          campgroundId={params.id}
          siteId={params.siteId}
          blocks={blocks}
        />
      </Suspense>
    </div>
  );
}

import { BackHeader } from "@/components/layout/back-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { getSitesOfCampground } from "@/data/campgrounds/get-campground-sites";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/page-metadata";
import { Plus } from "lucide-react";
import { Link, redirect } from "@/i18n/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { Suspense } from "react";
import SitesClient from "./SitesClient";

const PAGE_NAMESPACE = "sites.AdminSitesPage" as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return generatePageMetadata(PAGE_NAMESPACE, routes.platformAdmin.campgroundSites(id));
}

export default async function CampgroundEditPage({
  params: paramsPromise,
}: {
  params: Promise<{ id: string }>;
}) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const t_sites = await getTranslations("sites");
  const locale = await getLocale();

  const params = await paramsPromise;

  const [campgroundresult, sitesResult] = await Promise.all([
    getCampgroundAdminById(params.id),
    getSitesOfCampground(params.id),
  ]);

  if (!campgroundresult.success || !sitesResult.success) {
    return redirect({
      href: routes.platformAdmin.campgroundView(params.id),
      locale,
    });
  }

  const campground = campgroundresult.data!;
  const sites = sitesResult.data!;

  return (
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title", { name: campground.name })}
        description={t("pageHeader.description", {
          ownerName: campground.owner_full_name,
          ownerEmail: campground.owner_email,
        })}
        backTo={routes.platformAdmin.campgroundView(campground.id)}
        rightContent={
          <Button asChild size="lg">
            <Link
              href={routes.platformAdmin.campgroundSiteCreate(campground.id)}
            >
              <Plus className="mr-2 h-4 w-4" />
              {t_sites("actions.createSite")}
            </Link>
          </Button>
        }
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
        <SitesClient campground={campground} sites={sites} />
      </Suspense>
    </div>
  );
}

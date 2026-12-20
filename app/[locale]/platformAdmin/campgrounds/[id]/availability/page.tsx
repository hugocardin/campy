import { BackHeader } from "@/components/layout/back-header";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { getSitesOfCampground } from "@/data/campgrounds/get-campground-sites";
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

  const [sitesResult, blocksResult] = await Promise.all([
    getSitesOfCampground(params.id),
    getAvailabilityBlocksForCampground(params.id),
  ]);

  const campground = campgroundResult.data;

  if (!sitesResult.success || !blocksResult.success) {
    return (
      <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8 space-y-6">
        <BackHeader
          title={t("pageHeader.title", { name: campground.name })}
          description={t("pageHeader.description")}
          backTo={routes.platformAdmin.campgroundView(params.id)}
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
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title", { name: campground.name })}
        description={t("pageHeader.description")}
        backTo={routes.platformAdmin.campgroundView(params.id)}
      />

      <CampgroundAvailabilityClient
        campgroundId={params.id}
        sites={sitesResult.data.map((site) => ({
          id: site.id,
          name: site.name,
        }))}
        blocks={blocksResult.data.blocks}
        listFloor={blocksResult.data.listFloor}
      />
    </div>
  );
}

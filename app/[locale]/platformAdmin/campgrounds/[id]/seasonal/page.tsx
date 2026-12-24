import { BackHeader } from "@/components/layout/back-header";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { getCampgroundSeasonal } from "@/data/campgrounds/get-campground-seasonal";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/page-metadata";
import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import SeasonalClient from "./SeasonalClient";

const PAGE_NAMESPACE = "campgrounds.AdminCampgroundSeasonalPage" as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return generatePageMetadata(
    PAGE_NAMESPACE,
    routes.platformAdmin.campgroundSeasonal(id),
  );
}

export default async function CampgroundSeasonalPage({
  params: paramsPromise,
  searchParams: searchParamsPromise,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ season?: string }>;
}) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const locale = await getLocale();
  const params = await paramsPromise;
  const searchParams = await searchParamsPromise;

  const [campgroundResult, seasonalResult] = await Promise.all([
    getCampgroundAdminById(params.id),
    getCampgroundSeasonal(params.id, searchParams.season),
  ]);

  if (!campgroundResult.success || !seasonalResult.success) {
    return redirect({
      href: routes.platformAdmin.campgrounds(),
      locale,
    });
  }

  const campground = campgroundResult.data!;
  const seasonal = seasonalResult.data!;

  return (
    <div className="space-y-6">
      <BackHeader
        heading="h2"
        title={t("pageHeader.title", { name: campground.name })}
        description={t("pageHeader.description", {
          ownerName: campground.owner_full_name,
          ownerEmail: campground.owner_email,
        })}
      />
      <SeasonalClient
        campgroundId={campground.id}
        currency={campground.currency}
        data={seasonal}
      />
    </div>
  );
}

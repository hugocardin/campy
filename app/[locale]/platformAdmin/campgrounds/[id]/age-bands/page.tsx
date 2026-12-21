import { BackHeader } from "@/components/layout/back-header";
import { Skeleton } from "@/components/ui/skeleton";
import { getCampgroundAgeBands } from "@/data/campgrounds/get-campground-age-bands";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/page-metadata";
import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { Suspense } from "react";
import AgeBandsClient from "./AgeBandsClient";

const PAGE_NAMESPACE = "campgrounds.AdminCampgroundAgeBandsPage" as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return generatePageMetadata(
    PAGE_NAMESPACE,
    routes.platformAdmin.campgroundAgeBands(id),
  );
}

export default async function CampgroundAgeBandsPage({
  params: paramsPromise,
}: {
  params: Promise<{ id: string }>;
}) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const locale = await getLocale();
  const params = await paramsPromise;

  const [campgroundResult, bandsResult] = await Promise.all([
    getCampgroundAdminById(params.id),
    getCampgroundAgeBands(params.id),
  ]);

  if (!campgroundResult.success || !bandsResult.success) {
    return redirect({
      href: routes.platformAdmin.campgrounds(),
      locale,
    });
  }

  const campground = campgroundResult.data!;
  const bands = bandsResult.data!;

  return (
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title", { name: campground.name })}
        description={t("pageHeader.description", {
          ownerName: campground.owner_full_name,
          ownerEmail: campground.owner_email,
        })}
        backTo={routes.platformAdmin.campgroundView(campground.id)}
      />

      <Suspense
        fallback={
          <div className="space-y-6">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-50 w-full" />
          </div>
        }
      >
        <AgeBandsClient
          campgroundId={campground.id}
          currency={campground.currency}
          bands={bands}
        />
      </Suspense>
    </div>
  );
}

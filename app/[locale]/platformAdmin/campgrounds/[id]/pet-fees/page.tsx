import { BackHeader } from "@/components/layout/back-header";
import { Skeleton } from "@/components/ui/skeleton";
import { getCampgroundPetFeesForParkOps } from "@/data/campgrounds/get-campground-pet-fees";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/page-metadata";
import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { Suspense } from "react";
import PetFeesClient from "./PetFeesClient";

const PAGE_NAMESPACE = "campgrounds.AdminCampgroundPetFeesPage" as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return generatePageMetadata(
    PAGE_NAMESPACE,
    routes.platformAdmin.campgroundPetFees(id),
  );
}

export default async function CampgroundPetFeesPage({
  params: paramsPromise,
}: {
  params: Promise<{ id: string }>;
}) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const locale = await getLocale();
  const params = await paramsPromise;

  const [campgroundResult, petFeesResult] = await Promise.all([
    getCampgroundAdminById(params.id),
    getCampgroundPetFeesForParkOps(params.id),
  ]);

  if (!campgroundResult.success || !petFeesResult.success) {
    return redirect({
      href: routes.platformAdmin.campgrounds(),
      locale,
    });
  }

  const campground = campgroundResult.data!;
  const petFees = petFeesResult.data!;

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

      <Suspense
        fallback={
          <div className="space-y-6">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-50 w-full" />
          </div>
        }
      >
        <PetFeesClient
          campgroundId={campground.id}
          currency={campground.currency}
          petFeeAmount={petFees.petFeeAmount}
          petFeeMode={petFees.petFeeMode}
        />
      </Suspense>
    </div>
  );
}

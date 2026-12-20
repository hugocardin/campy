import { createCampgroundAction } from "@/app/actions/campgrounds-admin";
import CampgroundFormClient from "@/components/campground/CampgroundFormClient";
import { BackHeader } from "@/components/layout/back-header";
import { Skeleton } from "@/components/ui/skeleton";
import { getAllCommissionTypes } from "@/data/commission-types/get-commission-types";
import { getOwners } from "@/data/profile/get-owners";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/page-metadata";
import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { Suspense } from "react";

const PAGE_NAMESPACE = "campgrounds.AdminCampgroundCreatePage" as const;

export const generateMetadata = () => generatePageMetadata(PAGE_NAMESPACE, routes.platformAdmin.campgroundCreate());

export default async function CampgroundCreatePage() {
  const t = await getTranslations(PAGE_NAMESPACE);
  const locale = await getLocale();

  const [ownersresult, commissionTypesResult] = await Promise.all([
    getOwners(),
    getAllCommissionTypes(),
  ]);

  if (!ownersresult.success || !commissionTypesResult.success) {
    return redirect({
      href: routes.platformAdmin.campgrounds(),
      locale,
    });
  }

  const owners = ownersresult.data!;
  const commissionTypes = commissionTypesResult.data!;

  return (
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title")}
        description={t("pageHeader.description")}
        backTo={routes.platformAdmin.campgrounds()}
      />

      <Suspense
        fallback={
          <div className="space-y-6">
            <Skeleton className="h-50 w-full" />
          </div>
        }
      >
        <CampgroundFormClient
          owners={owners}
          commissionTypes={commissionTypes}
          onSubmit={createCampgroundAction}
          allowPlatformFields
        />
      </Suspense>
    </div>
  );
}

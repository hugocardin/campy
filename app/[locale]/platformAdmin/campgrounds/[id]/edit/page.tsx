import { updateCampgroundAction } from "@/app/actions/campgrounds-admin";
import { toCampgroundFormData } from "@/components/campground/campground-form-utils";
import CampgroundFormClient from "@/components/campground/CampgroundFormClient";
import { BackHeader } from "@/components/layout/back-header";
import { Skeleton } from "@/components/ui/skeleton";
import { getCampgroundCurrencyLockReason } from "@/data/campgrounds/get-campground-currency-lock";
import { getCampgroundHasSharedTurnoverDay } from "@/data/campgrounds/get-campground-shared-turnover";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { getAllCommissionTypes } from "@/data/commission-types/get-commission-types";
import { getOwners } from "@/data/profile/get-owners";
import { DbErrorCode } from "@/lib/errors";
import { routes } from "@/lib/routes";
import { requireParkOpsSession } from "@/lib/supabase/require-park-ops";
import { generatePageMetadata } from "@/lib/page-metadata";
import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { Suspense } from "react";

const PAGE_NAMESPACE = "campgrounds.AdminCampgroundEditPage" as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return generatePageMetadata(PAGE_NAMESPACE, routes.platformAdmin.campgroundEdit(id));
}

export default async function CampgroundEditPage({
  params: paramsPromise,
}: {
  params: Promise<{ id: string }>;
}) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const tParkOps = await getTranslations("campgrounds.parkOps");
  const locale = await getLocale();

  const params = await paramsPromise;
  // Ownership gated by [id]/layout.tsx; session cached with layout lookup.
  const auth = await requireParkOpsSession();
  if (!auth.success) {
    return redirect({
      href:
        auth.errorCode === DbErrorCode.DB_SESSION_EXPIRED
          ? routes.auth()
          : routes.home(),
      locale,
    });
  }

  const campgroundresult = await getCampgroundAdminById(params.id);
  if (!campgroundresult.success) {
    return redirect({
      href: routes.platformAdmin.campgrounds(),
      locale,
    });
  }

  const campground = campgroundresult.data!;
  const allowPlatformFields = auth.data.isPlatformAdmin;

  const [sharedTurnoverResult, ownersResult, lockResult, commissionTypesResult] =
    await Promise.all([
      getCampgroundHasSharedTurnoverDay(params.id),
      allowPlatformFields
        ? getOwners()
        : Promise.resolve({ success: true as const, data: [] }),
      getCampgroundCurrencyLockReason(params.id),
      allowPlatformFields
        ? getAllCommissionTypes()
        : Promise.resolve({ success: true as const, data: [] }),
    ]);
  const sharedTurnoverDay =
    campground.sameDayTurnover === false &&
    sharedTurnoverResult.success &&
    sharedTurnoverResult.data === true;

  if (!ownersResult.success || !commissionTypesResult.success) {
    return redirect({
      href: routes.platformAdmin.campgrounds(),
      locale,
    });
  }

  const owners = ownersResult.data!;
  const commissionTypes = commissionTypesResult.data!;
  // Fail closed on probe error with neutral "unknown" (not a false "sites").
  const currencyLockReason = lockResult.success
    ? lockResult.data
    : ("unknown" as const);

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

      {sharedTurnoverDay ? (
        <p className="rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm">
          {tParkOps("sharedTurnoverNote")}
        </p>
      ) : null}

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
        <CampgroundFormClient
          owners={owners}
          commissionTypes={commissionTypes}
          onSubmit={updateCampgroundAction}
          initialData={toCampgroundFormData(campground)}
          currencyLockReason={currencyLockReason}
          allowPlatformFields={allowPlatformFields}
        />
      </Suspense>
    </div>
  );
}

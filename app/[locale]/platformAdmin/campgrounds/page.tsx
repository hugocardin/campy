import { BackHeader } from "@/components/layout/back-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { getCampgroundsAdmin } from "@/data/campgrounds/get-campgrounds-admin";
import { DbErrorCode } from "@/lib/errors";
import { routes } from "@/lib/routes";
import { requireParkOpsSession } from "@/lib/supabase/require-park-ops";
import { generatePageMetadata } from "@/lib/page-metadata";
import { Plus } from "lucide-react";
import { Link, redirect } from "@/i18n/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { Suspense } from "react";
import CampgroundsClient from "./CampgroundsClient";

const PAGE_NAMESPACE = "campgrounds.AdminCampgroundsPage" as const;

export const generateMetadata = () => generatePageMetadata(PAGE_NAMESPACE, routes.platformAdmin.campgrounds());

export default async function CampgroundsAdminPage() {
  const t = await getTranslations(PAGE_NAMESPACE);
  const t_campgrounds = await getTranslations("campgrounds");
  const locale = await getLocale();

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

  const campgroundsresult = await getCampgroundsAdmin();

  if (!campgroundsresult.success) {
    return redirect({
      href: auth.data.isPlatformAdmin
        ? routes.platformAdmin.root()
        : routes.home(),
      locale,
    });
  }

  const campgrounds = campgroundsresult.data!;
  const isPlatformAdmin = auth.data.isPlatformAdmin;

  return (
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title")}
        description={t("pageHeader.description")}
        backTo={
          isPlatformAdmin ? routes.platformAdmin.root() : routes.home()
        }
        rightContent={
          isPlatformAdmin ? (
            <Button asChild size="lg">
              <Link href={routes.platformAdmin.campgroundCreate()}>
                <Plus className="mr-2 h-4 w-4" />
                {t_campgrounds("actions.createCampground")}
              </Link>
            </Button>
          ) : undefined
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
        <CampgroundsClient campgrounds={campgrounds} />
      </Suspense>
    </div>
  );
}

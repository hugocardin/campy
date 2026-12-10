import { BackHeader } from "@/components/layout/back-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { getCampgroundsAdmin } from "@/data/campgrounds/get-campgrounds-admin";
import { USER_ROLE_PLATEFORMADMIN } from "@/lib/constants";
import { DbErrorCode } from "@/lib/errors";
import { routes } from "@/lib/routes";
import { requireParkOpsSession } from "@/lib/supabase/require-park-ops";
import { generatePageMetadata } from "@/lib/utils";
import { Plus } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import CampgroundsClient from "./CampgroundsClient";

const PAGE_NAMESPACE = "campgrounds.AdminCampgroundsPage" as const;

export const generateMetadata = () => generatePageMetadata(PAGE_NAMESPACE);

export default async function CampgroundsAdminPage() {
  const t = await getTranslations(PAGE_NAMESPACE);
  const t_campgrounds = await getTranslations("campgrounds");

  const auth = await requireParkOpsSession();
  if (!auth.success) {
    redirect(
      auth.errorCode === DbErrorCode.DB_SESSION_EXPIRED
        ? routes.auth()
        : routes.home(),
    );
  }

  const campgroundsresult = await getCampgroundsAdmin();

  if (!campgroundsresult.success) {
    redirect(
      auth.data.isPlatformAdmin
        ? routes.platformAdmin.root()
        : routes.home(),
    );
  }

  const campgrounds = campgroundsresult.data!;
  const isPlatformAdmin =
    auth.data.roleName === USER_ROLE_PLATEFORMADMIN;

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

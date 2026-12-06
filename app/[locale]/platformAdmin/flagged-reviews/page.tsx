import { BackHeader } from "@/components/layout/back-header";
import { Skeleton } from "@/components/ui/skeleton";
import { getOpenFlaggedReviews } from "@/data/reviews/get-open-flagged-reviews";
import { getUserRoleName } from "@/data/users/get-user-role";
import {
  USER_ROLE_ADMIN,
  USER_ROLE_PLATEFORMADMIN,
} from "@/lib/constants";
import { routes } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { generatePageMetadata } from "@/lib/utils";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import FlaggedReviewsClient from "./FlaggedReviewsClient";

const PAGE_NAMESPACE = "flaggedReviews.AdminFlaggedReviewsPage" as const;

export const generateMetadata = () => generatePageMetadata(PAGE_NAMESPACE);

export default async function FlaggedReviewsAdminPage() {
  const t = await getTranslations(PAGE_NAMESPACE);

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect(routes.auth());
  }

  const roleResult = await getUserRoleName(user.id);
  if (
    !roleResult.success ||
    (roleResult.data !== USER_ROLE_ADMIN &&
      roleResult.data !== USER_ROLE_PLATEFORMADMIN)
  ) {
    redirect(routes.home());
  }

  const flagsResult = await getOpenFlaggedReviews();
  if (!flagsResult.success) {
    redirect(
      roleResult.data === USER_ROLE_PLATEFORMADMIN
        ? routes.platformAdmin.root()
        : routes.home(),
    );
  }

  const backTo =
    roleResult.data === USER_ROLE_PLATEFORMADMIN
      ? routes.platformAdmin.root()
      : routes.home();

  return (
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title")}
        description={t("pageHeader.description")}
        backTo={backTo}
      />

      <Suspense
        fallback={
          <div className="space-y-6">
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        }
      >
        <FlaggedReviewsClient groups={flagsResult.data} />
      </Suspense>
    </div>
  );
}

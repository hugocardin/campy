import { ErrorAlert } from "@/components/alerts/ErrorAlert";
import { BackHeader } from "@/components/layout/back-header";
import { getOpenFlaggedReviews } from "@/data/reviews/get-open-flagged-reviews";
import { USER_ROLE_PLATEFORMADMIN } from "@/lib/constants";
import {
  DbErrorCode,
  getActionErrorId,
  translateErrorCode,
  withErrorReference,
} from "@/lib/errors";
import { routes } from "@/lib/routes";
import { requireSupportAdmin } from "@/lib/supabase/require-support-admin";
import { generatePageMetadata } from "@/lib/page-metadata";
import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import FlaggedReviewsClient from "./FlaggedReviewsClient";

const PAGE_NAMESPACE = "flaggedReviews.AdminFlaggedReviewsPage" as const;

export const generateMetadata = () => generatePageMetadata(PAGE_NAMESPACE, routes.platformAdmin.flaggedReviews());

export default async function FlaggedReviewsAdminPage() {
  const t = await getTranslations(PAGE_NAMESPACE);
  const locale = await getLocale();
  const tc = await getTranslations("common");
  const t_errors = await getTranslations("errors");

  const auth = await requireSupportAdmin();
  if (!auth.success) {
    return redirect({
      href:
        auth.errorCode === DbErrorCode.DB_SESSION_EXPIRED
          ? routes.auth()
          : routes.home(),
      locale,
    });
  }

  const flagsResult = await getOpenFlaggedReviews();
  const backTo =
    auth.data.roleName === USER_ROLE_PLATEFORMADMIN
      ? routes.platformAdmin.root()
      : routes.home();

  let loadError: string | null = null;
  if (!flagsResult.success) {
    loadError = withErrorReference(
      translateErrorCode(
        flagsResult.errorCode,
        t_errors,
        tc("error"),
        flagsResult.details,
      ),
      flagsResult.details,
      (errorId) => tc("errorReference", { errorId }),
    );
  }

  return (
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title")}
        description={t("pageHeader.description")}
        backTo={backTo}
      />

      {loadError ? (
        <ErrorAlert
          errorMsg={loadError}
          errorId={
            flagsResult.success
              ? null
              : (getActionErrorId(flagsResult.details) ?? null)
          }
        />
      ) : (
        <FlaggedReviewsClient
          groups={flagsResult.success ? flagsResult.data.groups : []}
          hasMore={flagsResult.success ? flagsResult.data.hasMore : false}
        />
      )}
    </div>
  );
}

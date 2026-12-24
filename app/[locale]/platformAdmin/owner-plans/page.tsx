import { ErrorAlert } from "@/components/alerts/ErrorAlert";
import { BackHeader } from "@/components/layout/back-header";
import { getOwnerPlanSettings } from "@/data/owner-plans/get-owner-plan-settings";
import {
  translateErrorCode,
  withErrorReference,
} from "@/lib/errors";
import { generatePageMetadata } from "@/lib/page-metadata";
import { routes } from "@/lib/routes";
import { requirePlatformAdmin } from "@/lib/supabase/require-platform-admin";
import { redirect } from "@/i18n/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import OwnerPlansClient from "./OwnerPlansClient";

const PAGE_NAMESPACE = "ownerPlans.AdminOwnerPlansPage" as const;

export const generateMetadata = () =>
  generatePageMetadata(PAGE_NAMESPACE, routes.platformAdmin.ownerPlans());

export default async function OwnerPlansAdminPage() {
  const locale = await getLocale();
  const auth = await requirePlatformAdmin();
  if (!auth.success) {
    return redirect({ href: routes.home(), locale });
  }

  const t = await getTranslations(PAGE_NAMESPACE);
  const t_errors = await getTranslations("errors");
  const tc = await getTranslations("common");
  const settings = await getOwnerPlanSettings();

  return (
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title")}
        description={t("pageHeader.description")}
        backTo={routes.platformAdmin.root()}
      />
      {!settings.success ? (
        <ErrorAlert
          errorMsg={withErrorReference(
            translateErrorCode(
              settings.errorCode,
              t_errors,
              t("loadError"),
              settings.details,
            ),
            settings.details,
            (errorId) => tc("errorReference", { errorId }),
          )}
        />
      ) : (
        <OwnerPlansClient
          fees={settings.data.fees}
          refundRules={settings.data.refundRules}
        />
      )}
    </div>
  );
}

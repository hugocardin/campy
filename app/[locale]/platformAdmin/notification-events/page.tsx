import { ErrorAlert } from "@/components/alerts/ErrorAlert";
import { BackHeader } from "@/components/layout/back-header";
import { getAdminNotificationEventSettings } from "@/data/notifications/get-admin-event-settings";
import { redirect } from "@/i18n/navigation";
import {
  translateErrorCode,
  withErrorReference,
} from "@/lib/errors";
import { generatePageMetadata } from "@/lib/page-metadata";
import { routes } from "@/lib/routes";
import { requirePlatformAdmin } from "@/lib/supabase/require-platform-admin";
import { getLocale, getTranslations } from "next-intl/server";
import NotificationEventsClient from "./NotificationEventsClient";

const PAGE_NAMESPACE = "notifications.AdminNotificationEventsPage" as const;

export const generateMetadata = () =>
  generatePageMetadata(
    PAGE_NAMESPACE,
    routes.platformAdmin.notificationEvents(),
  );

export default async function NotificationEventsAdminPage() {
  const locale = await getLocale();
  const auth = await requirePlatformAdmin();
  if (!auth.success) {
    return redirect({ href: routes.home(), locale });
  }

  const t = await getTranslations(PAGE_NAMESPACE);
  const tErrors = await getTranslations("errors");
  const tc = await getTranslations("common");
  const settings = await getAdminNotificationEventSettings();

  return (
    <div className="container mx-auto px-4 py-8 sm:px-6 lg:px-8">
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
              tErrors,
              t("loadError"),
              settings.details,
            ),
            settings.details,
            (errorId) => tc("errorReference", { errorId }),
          )}
        />
      ) : (
        <NotificationEventsClient
          events={settings.data.events}
          audit={settings.data.audit}
        />
      )}
    </div>
  );
}

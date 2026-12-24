import AccountPageShell from "@/components/profile/AccountPageShell";
import NotificationsListClient from "@/components/notifications/NotificationsListClient";
import { listMyNotifications } from "@/data/notifications/list-my-notifications";
import { requireCurrentProfile } from "@/data/profile/require-current-profile";
import { generatePageMetadata } from "@/lib/page-metadata";
import { routes } from "@/lib/routes";
import { getTranslations } from "next-intl/server";

const PAGE_NAMESPACE = "notifications.NotificationsPage" as const;

export const generateMetadata = () =>
  generatePageMetadata(PAGE_NAMESPACE, routes.profileNotifications());

export default async function ProfileNotificationsPage() {
  const t = await getTranslations(PAGE_NAMESPACE);
  await requireCurrentProfile();
  const result = await listMyNotifications(50);

  return (
    <AccountPageShell
      title={t("pageHeader.title")}
      description={t("pageHeader.description")}
      current="notifications"
    >
      <NotificationsListClient
        notifications={result.success ? result.data : []}
      />
    </AccountPageShell>
  );
}

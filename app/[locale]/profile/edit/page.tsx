import { updateProfileAction } from "@/app/actions/profile";
import { BackHeader } from "@/components/layout/back-header";
import NotificationSettingsGrid from "@/components/notifications/NotificationSettingsGrid";
import ProfileFormClient from "@/components/profile/ProfileFormClient";
import { getMyNotificationSettings } from "@/data/notifications/get-my-notification-settings";
import { requireCurrentProfile } from "@/data/profile/require-current-profile";
import { buildNotificationSettingsGrid } from "@/lib/notifications/preferences";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/page-metadata";
import { getTranslations } from "next-intl/server";

const PAGE_NAMESPACE = "profile.ProfileEditPage" as const;

export const generateMetadata = () => generatePageMetadata(PAGE_NAMESPACE, routes.profileEdit());

export default async function ProfileEditPage() {
  const t = await getTranslations(PAGE_NAMESPACE);
  const { profile } = await requireCurrentProfile();
  const settings = await getMyNotificationSettings();
  const rows = settings.success
    ? settings.data
    : buildNotificationSettingsGrid({
        role: profile.role_name,
        legacyEmailOnNewMessage: profile.email_on_new_message,
      });

  return (
    <div className="container mx-auto space-y-8 py-8 px-4 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title")}
        description={t("pageHeader.description")}
        backTo={routes.profile()}
      />

      <ProfileFormClient profile={profile} onSubmit={updateProfileAction} />
      <NotificationSettingsGrid rows={rows} />
    </div>
  );
}

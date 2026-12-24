import AccountPageShell from "@/components/profile/AccountPageShell";
import { countUnreadMyMessageThreads } from "@/data/messages/list-my-message-threads";
import { requireCurrentProfile } from "@/data/profile/require-current-profile";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/page-metadata";
import { getTranslations } from "next-intl/server";
import ProfileClient from "./ProfileClient";

const PAGE_NAMESPACE = "profile.ProfilePage" as const;

export const generateMetadata = () => generatePageMetadata(PAGE_NAMESPACE, routes.profile());

export default async function ProfilePage() {
  const t = await getTranslations(PAGE_NAMESPACE);
  const { user, profile } = await requireCurrentProfile();
  const unreadMessages = await countUnreadMyMessageThreads();

  return (
    <AccountPageShell
      title={t("pageHeader.title")}
      description={t("pageHeader.description")}
      current="profile"
    >
      <ProfileClient
        profile={profile}
        user={user}
        unreadMessages={unreadMessages}
      />
    </AccountPageShell>
  );
}

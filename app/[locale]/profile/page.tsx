import { BackHeader } from "@/components/layout/back-header";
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
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title")}
        description={t("pageHeader.description")}
      />

      <ProfileClient
        profile={profile}
        user={user}
        unreadMessages={unreadMessages}
      />
    </div>
  );
}

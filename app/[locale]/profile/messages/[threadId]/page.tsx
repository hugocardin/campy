import MessageThreadPanel from "@/components/messaging/MessageThreadPanel";
import { BackHeader } from "@/components/layout/back-header";
import { getMessageThread } from "@/data/messages/get-message-thread";
import { requireCurrentProfile } from "@/data/profile/require-current-profile";
import { generatePageMetadata } from "@/lib/page-metadata";
import { isUuid } from "@/lib/is-uuid";
import { routes } from "@/lib/routes";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

const PAGE_NAMESPACE = "messaging.GuestThreadPage" as const;

type PageProps = {
  params: Promise<{ threadId: string }>;
};

export async function generateMetadata({ params }: PageProps) {
  const { threadId } = await params;
  return generatePageMetadata(
    PAGE_NAMESPACE,
    isUuid(threadId)
      ? routes.profileMessageThread(threadId)
      : routes.profileMessages(),
  );
}

export default async function ProfileMessageThreadPage({ params }: PageProps) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const { threadId } = await params;
  await requireCurrentProfile();

  if (!isUuid(threadId)) {
    notFound();
  }

  const result = await getMessageThread(threadId);
  if (!result.success || !result.data.header.viewerIsGuest) {
    notFound();
  }

  return (
    <div className="container mx-auto px-4 py-8 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title", {
          name: result.data.header.campgroundName,
        })}
        description={t("pageHeader.description")}
        backTo={routes.profileMessages()}
      />
      <MessageThreadPanel
        header={result.data.header}
        initialMessages={result.data.messages}
        initialHasOlder={result.data.hasOlder}
        initialOlderCursor={result.data.olderCursor}
      />
    </div>
  );
}

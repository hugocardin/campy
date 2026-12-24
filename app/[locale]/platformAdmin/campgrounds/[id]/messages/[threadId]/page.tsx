import MessageThreadPanel from "@/components/messaging/MessageThreadPanel";
import { BackHeader } from "@/components/layout/back-header";
import { getMessageThread } from "@/data/messages/get-message-thread";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { redirect } from "@/i18n/navigation";
import { generatePageMetadata } from "@/lib/page-metadata";
import { isUuid } from "@/lib/is-uuid";
import { routes } from "@/lib/routes";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

const PAGE_NAMESPACE = "messaging.ParkThreadPage" as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string; threadId: string }>;
}) {
  const { id, threadId } = await params;
  return generatePageMetadata(
    PAGE_NAMESPACE,
    isUuid(threadId)
      ? routes.platformAdmin.campgroundMessageThread(id, threadId)
      : routes.platformAdmin.campgroundMessages(id),
  );
}

export default async function CampgroundMessageThreadPage({
  params: paramsPromise,
}: {
  params: Promise<{ id: string; threadId: string }>;
}) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const tMessaging = await getTranslations("messaging");
  const locale = await getLocale();
  const params = await paramsPromise;

  if (!isUuid(params.threadId)) {
    notFound();
  }

  const campgroundResult = await getCampgroundAdminById(params.id);
  if (!campgroundResult.success) {
    return redirect({
      href: routes.platformAdmin.campgrounds(),
      locale,
    });
  }

  const result = await getMessageThread(params.threadId);
  if (
    !result.success ||
    result.data.header.campgroundId !== params.id ||
    result.data.header.viewerIsGuest
  ) {
    notFound();
  }

  const guestLabel = result.data.header.guestDeleted
    ? tMessaging("deletedGuest")
    : (result.data.header.guestFullName ?? tMessaging("guestFallback"));

  return (
    <div className="space-y-6">
      <BackHeader
        heading="h2"
        title={t("pageHeader.title", { name: guestLabel })}
        description={t("pageHeader.description", {
          park: campgroundResult.data.name,
        })}
        backTo={routes.platformAdmin.campgroundMessages(params.id)}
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

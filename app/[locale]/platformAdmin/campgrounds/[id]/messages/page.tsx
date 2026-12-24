import { BackHeader } from "@/components/layout/back-header";
import MessageInboxList from "@/components/messaging/MessageInboxList";
import { Card, CardContent } from "@/components/ui/card";
import { listCampgroundMessageThreads } from "@/data/messages/list-campground-message-threads";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { redirect } from "@/i18n/navigation";
import { generatePageMetadata } from "@/lib/page-metadata";
import { routes } from "@/lib/routes";
import { getLocale, getTranslations } from "next-intl/server";

const PAGE_NAMESPACE = "messaging.ParkInboxPage" as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return generatePageMetadata(
    PAGE_NAMESPACE,
    routes.platformAdmin.campgroundMessages(id),
  );
}

export default async function CampgroundMessagesPage({
  params: paramsPromise,
}: {
  params: Promise<{ id: string }>;
}) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const locale = await getLocale();
  const params = await paramsPromise;

  const campgroundResult = await getCampgroundAdminById(params.id);
  if (!campgroundResult.success) {
    return redirect({
      href: routes.platformAdmin.campgrounds(),
      locale,
    });
  }

  const threadsResult = await listCampgroundMessageThreads(params.id);

  return (
    <div className="space-y-6">
      <BackHeader
        heading="h2"
        title={t("pageHeader.title", { name: campgroundResult.data.name })}
        description={t("pageHeader.description")}
      />

      {!threadsResult.success ? (
        <p className="text-destructive">{t("loadError")}</p>
      ) : threadsResult.data.threads.length === 0 ? (
        <Card className="border-border/60 shadow-sm">
          <CardContent className="px-6 py-12 text-center text-sm text-muted-foreground">
            {t("empty")}
          </CardContent>
        </Card>
      ) : (
        <MessageInboxList
          variant="park"
          campgroundId={params.id}
          initialThreads={threadsResult.data.threads}
          initialHasMore={threadsResult.data.hasMore}
          initialCursor={threadsResult.data.nextCursor}
        />
      )}
    </div>
  );
}

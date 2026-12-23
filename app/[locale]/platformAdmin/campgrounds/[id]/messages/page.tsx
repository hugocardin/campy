import { BackHeader } from "@/components/layout/back-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { listCampgroundMessageThreads } from "@/data/messages/list-campground-message-threads";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { Link, redirect } from "@/i18n/navigation";
import { formatCanadianDateTime } from "@/lib/format-locale";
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
  const tMessaging = await getTranslations("messaging");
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
      ) : threadsResult.data.length === 0 ? (
        <Card className="border-border/60 shadow-sm">
          <CardContent className="px-6 py-12 text-center text-sm text-muted-foreground">
            {t("empty")}
          </CardContent>
        </Card>
      ) : (
        <ul className="space-y-3">
          {threadsResult.data.map((thread) => {
            const guestLabel = thread.guestDeleted
              ? tMessaging("deletedGuest")
              : (thread.guestFullName ?? tMessaging("guestFallback"));
            return (
              <li key={thread.id}>
                <Link
                  href={routes.platformAdmin.campgroundMessageThread(
                    params.id,
                    thread.id,
                  )}
                  className="block rounded-xl border border-border bg-card p-4 shadow-sm transition-colors hover:bg-secondary/40"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <p className="truncate font-semibold tracking-tight">
                        {guestLabel}
                      </p>
                      <p className="truncate text-sm text-muted-foreground">
                        {thread.lastMessagePreview ?? tMessaging("noPreview")}
                      </p>
                      {thread.lastMessageAt ? (
                        <p className="text-xs text-muted-foreground">
                          {formatCanadianDateTime(
                            locale,
                            new Date(thread.lastMessageAt),
                            { dateStyle: "medium", timeStyle: "short" },
                          )}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-2">
                      {thread.unread ? (
                        <Badge className="border-primary-border bg-primary-soft text-primary">
                          {tMessaging("unread")}
                        </Badge>
                      ) : null}
                      {thread.bookingId ? (
                        <Badge variant="outline">
                          {tMessaging("bookingLinked")}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

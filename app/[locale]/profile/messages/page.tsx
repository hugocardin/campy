import { BackHeader } from "@/components/layout/back-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { listMyMessageThreads } from "@/data/messages/list-my-message-threads";
import { requireCurrentProfile } from "@/data/profile/require-current-profile";
import { Link } from "@/i18n/navigation";
import { formatCanadianDateTime } from "@/lib/format-locale";
import { generatePageMetadata } from "@/lib/page-metadata";
import { routes } from "@/lib/routes";
import { MessageSquare } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";

const PAGE_NAMESPACE = "messaging.GuestInboxPage" as const;

export const generateMetadata = () =>
  generatePageMetadata(PAGE_NAMESPACE, routes.profileMessages());

export default async function ProfileMessagesPage() {
  const t = await getTranslations(PAGE_NAMESPACE);
  const tMessaging = await getTranslations("messaging");
  const locale = await getLocale();
  await requireCurrentProfile();
  const result = await listMyMessageThreads();

  return (
    <div className="container mx-auto px-4 py-8 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title")}
        description={t("pageHeader.description")}
        backTo={routes.profile()}
      />

      {!result.success ? (
        <Card className="border-border/60 shadow-sm">
          <CardContent className="px-6 py-12 text-center">
            <p className="text-sm text-muted-foreground">{t("loadError")}</p>
          </CardContent>
        </Card>
      ) : result.data.length === 0 ? (
        <Card className="border-border/60 shadow-sm">
          <CardContent className="flex flex-col items-center gap-4 px-6 py-16 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <MessageSquare className="h-7 w-7" aria-hidden />
            </div>
            <div className="max-w-md space-y-2">
              <h2 className="text-xl font-semibold tracking-tight">
                {t("empty.title")}
              </h2>
              <p className="text-sm text-muted-foreground">
                {t("empty.description")}
              </p>
            </div>
            <Button asChild className="mt-2">
              <Link href={routes.home()}>{t("browseCta")}</Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <ul className="space-y-3">
          {result.data.map((thread) => (
            <li key={thread.id}>
              <Link
                href={routes.profileMessageThread(thread.id)}
                className="block rounded-xl border border-border bg-card p-4 shadow-sm transition-colors hover:bg-secondary/40"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <p className="truncate font-semibold tracking-tight">
                      {thread.campgroundName}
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
                      <Badge variant="outline">{tMessaging("bookingLinked")}</Badge>
                    ) : null}
                  </div>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

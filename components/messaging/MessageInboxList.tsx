"use client";

import {
  loadMoreCampgroundMessageThreadsAction,
  loadMoreMyMessageThreadsAction,
} from "@/app/actions/messages";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { translateErrorCode } from "@/lib/errors";
import { formatCanadianDateTime } from "@/lib/format-locale";
import {
  appendInboxThreads,
  type GuestMessageThread,
  type MessageInboxCursor,
  type ParkMessageThread,
} from "@/lib/messaging";
import { routes } from "@/lib/routes";
import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";

type GuestProps = {
  variant: "guest";
  initialThreads: GuestMessageThread[];
  initialHasMore: boolean;
  initialCursor: MessageInboxCursor | null;
};

type ParkProps = {
  variant: "park";
  campgroundId: string;
  initialThreads: ParkMessageThread[];
  initialHasMore: boolean;
  initialCursor: MessageInboxCursor | null;
};

type Props = GuestProps | ParkProps;

export default function MessageInboxList(props: Props) {
  const t = useTranslations("messaging");
  const tErrors = useTranslations("errors");
  const locale = useLocale();
  const [guestThreads, setGuestThreads] = useState(
    props.variant === "guest" ? props.initialThreads : [],
  );
  const [parkThreads, setParkThreads] = useState(
    props.variant === "park" ? props.initialThreads : [],
  );
  const [hasMore, setHasMore] = useState(props.initialHasMore);
  const [cursor, setCursor] = useState(props.initialCursor);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function handleLoadMore() {
    if (!hasMore || !cursor || pending) return;
    setError(null);
    startTransition(async () => {
      try {
        if (props.variant === "guest") {
          const result = await loadMoreMyMessageThreadsAction({
            beforeLastMessageAt: cursor.lastMessageAt,
            beforeId: cursor.id,
          });
          if (!result.success) {
            setError(
              translateErrorCode(result.errorCode, tErrors, t("loadMoreFailed")),
            );
            return;
          }
          setGuestThreads((current) =>
            appendInboxThreads(current, result.data.threads),
          );
          setHasMore(result.data.hasMore);
          setCursor(result.data.nextCursor);
          return;
        }
        const result = await loadMoreCampgroundMessageThreadsAction({
          campgroundId: props.campgroundId,
          beforeLastMessageAt: cursor.lastMessageAt,
          beforeId: cursor.id,
        });
        if (!result.success) {
          setError(
            translateErrorCode(result.errorCode, tErrors, t("loadMoreFailed")),
          );
          return;
        }
        setParkThreads((current) =>
          appendInboxThreads(current, result.data.threads),
        );
        setHasMore(result.data.hasMore);
        setCursor(result.data.nextCursor);
      } catch {
        setError(t("loadMoreFailed"));
      }
    });
  }

  const threads: Array<GuestMessageThread | ParkMessageThread> =
    props.variant === "guest" ? guestThreads : parkThreads;

  return (
    <div className="space-y-3">
      <ul className="space-y-3">
        {threads.map((thread) => {
          const href =
            props.variant === "guest"
              ? routes.profileMessageThread(thread.id)
              : routes.platformAdmin.campgroundMessageThread(
                  props.campgroundId,
                  thread.id,
                );
          const title =
            props.variant === "guest"
              ? (thread as GuestMessageThread).campgroundName
              : (thread as ParkMessageThread).guestDeleted
                ? t("deletedGuest")
                : ((thread as ParkMessageThread).guestFullName ??
                  t("guestFallback"));
          return (
            <li key={thread.id}>
              <Link
                href={href}
                className="block rounded-xl border border-border bg-card p-4 shadow-sm transition-colors hover:bg-secondary/40"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <p className="truncate font-semibold tracking-tight">
                      {title}
                    </p>
                    <p className="truncate text-sm text-muted-foreground">
                      {thread.lastMessagePreview ?? t("noPreview")}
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
                        {t("unread")}
                      </Badge>
                    ) : null}
                    {thread.bookingId ? (
                      <Badge variant="outline">{t("bookingLinked")}</Badge>
                    ) : null}
                  </div>
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {hasMore ? (
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          aria-busy={pending || undefined}
          onClick={handleLoadMore}
        >
          {pending ? t("loadingMore") : t("loadMore")}
        </Button>
      ) : null}
    </div>
  );
}

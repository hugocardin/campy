"use client";

import {
  loadOlderMessageThreadMessagesAction,
  markMessageThreadReadAction,
  pollMessageThreadAction,
  postMessageAction,
} from "@/app/actions/messages";
import MessageComposer from "@/components/messaging/MessageComposer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useRouter } from "@/i18n/navigation";
import { translateErrorCode } from "@/lib/errors";
import { formatCanadianDateTime } from "@/lib/format-locale";
import {
  MESSAGE_POLL_MS,
  firstMessageCursor,
  lastMessageCursor,
  mergeThreadMessages,
  type MessageThreadHeader,
  type MessageThreadMessage,
} from "@/lib/messaging";
import { cn } from "@/lib/utils";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

type Props = {
  header: MessageThreadHeader;
  initialMessages: MessageThreadMessage[];
  initialHasOlder: boolean;
  initialOlderCursor: { createdAt: string; id: string } | null;
};

export default function MessageThreadPanel({
  header,
  initialMessages,
  initialHasOlder,
  initialOlderCursor,
}: Props) {
  const t = useTranslations("messaging");
  const tErrors = useTranslations("errors");
  const locale = useLocale();
  const router = useRouter();
  const [messages, setMessages] = useState(initialMessages);
  const [hasOlder, setHasOlder] = useState(initialHasOlder);
  const [olderCursor, setOlderCursor] = useState(initialOlderCursor);
  const [olderError, setOlderError] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef(messages);
  const inFlightRef = useRef(false);
  const threadIdRef = useRef(header.id);
  const pendingScrollRestore = useRef<{
    height: number;
    top: number;
  } | null>(null);
  const stickToBottomRef = useRef(true);
  const skipBottomOnPrependRef = useRef(false);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  // router.refresh() replaces initialMessages; useState keeps the first copy
  // unless those rows are merged into the open thread.
  useEffect(() => {
    if (threadIdRef.current !== header.id) {
      threadIdRef.current = header.id;
      messagesRef.current = initialMessages;
      setMessages(initialMessages);
      setHasOlder(initialHasOlder);
      setOlderCursor(initialOlderCursor);
      setOlderError(null);
      setLoadingOlder(false);
      stickToBottomRef.current = true;
      pendingScrollRestore.current = null;
      skipBottomOnPrependRef.current = false;
      return;
    }
    setMessages((current) => {
      const merged = mergeThreadMessages(current, initialMessages);
      messagesRef.current = merged;
      return merged;
    });
  }, [header.id, initialMessages, initialHasOlder, initialOlderCursor]);

  async function markRenderedRead(nextMessages: MessageThreadMessage[]) {
    const cursor = lastMessageCursor(nextMessages);
    const marked = await markMessageThreadReadAction({
      threadId: header.id,
      campgroundId: header.campgroundId,
      readUpTo: cursor?.createdAt ?? null,
    });
    if (marked.success) {
      window.dispatchEvent(new Event("campy:messages-read"));
      router.refresh();
    }
  }

  useEffect(() => {
    void markRenderedRead(messagesRef.current);
    // Mark once for the thread that was opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [header.id]);

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const pending = pendingScrollRestore.current;
    if (scroller && pending) {
      scroller.scrollTop = scroller.scrollHeight - pending.height + pending.top;
      pendingScrollRestore.current = null;
      skipBottomOnPrependRef.current = false;
      return;
    }
    if (skipBottomOnPrependRef.current) {
      skipBottomOnPrependRef.current = false;
      return;
    }
    if (stickToBottomRef.current) {
      endRef.current?.scrollIntoView({ block: "end" });
    }
  }, [messages, header.id]);

  useEffect(() => {
    let cancelled = false;

    async function poll() {
      if (cancelled || inFlightRef.current) return;
      if (document.visibilityState !== "visible") return;
      inFlightRef.current = true;
      try {
        const cursor = lastMessageCursor(messagesRef.current);
        const result = await pollMessageThreadAction({
          threadId: header.id,
          afterCreatedAt: cursor?.createdAt ?? null,
          afterId: cursor?.id ?? null,
        });
        if (cancelled || !result.success) return;
        if (result.data.length === 0) return;
        const merged = mergeThreadMessages(messagesRef.current, result.data);
        messagesRef.current = merged;
        setMessages(merged);
        await markRenderedRead(merged);
      } finally {
        inFlightRef.current = false;
      }
    }

    const timer = window.setInterval(() => {
      void poll();
    }, MESSAGE_POLL_MS);

    function onVisible() {
      if (document.visibilityState === "visible") void poll();
    }
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // Poll timer stays tied to the open thread; the cursor lives in a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [header.id]);

  async function handleLoadOlder() {
    if (!hasOlder || loadingOlder) return;
    const cursor = olderCursor ?? firstMessageCursor(messagesRef.current);
    if (!cursor) return;
    const requestThreadId = header.id;
    setOlderError(null);
    setLoadingOlder(true);
    try {
      const result = await loadOlderMessageThreadMessagesAction({
        threadId: requestThreadId,
        beforeCreatedAt: cursor.createdAt,
        beforeId: cursor.id,
      });
      if (threadIdRef.current !== requestThreadId) return;
      if (!result.success) {
        setOlderError(
          translateErrorCode(result.errorCode, tErrors, t("loadOlderFailed")),
        );
        return;
      }
      const merged = mergeThreadMessages(
        result.data.messages,
        messagesRef.current,
      );
      if (merged !== messagesRef.current) {
        const scroller = scrollerRef.current;
        if (scroller) {
          pendingScrollRestore.current = {
            height: scroller.scrollHeight,
            top: scroller.scrollTop,
          };
        }
        skipBottomOnPrependRef.current = true;
        stickToBottomRef.current = false;
      }
      messagesRef.current = merged;
      setMessages(merged);
      setHasOlder(result.data.hasMore);
      setOlderCursor(result.data.nextCursor);
    } catch {
      if (threadIdRef.current !== requestThreadId) return;
      pendingScrollRestore.current = null;
      skipBottomOnPrependRef.current = false;
      setOlderError(t("loadOlderFailed"));
    } finally {
      if (threadIdRef.current === requestThreadId) {
        setLoadingOlder(false);
      }
    }
  }

  const guestLabel = header.guestDeleted
    ? t("deletedGuest")
    : (header.guestFullName ?? t("guestFallback"));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {header.bookingId ? (
          <Badge variant="secondary">{t("bookingLinked")}</Badge>
        ) : (
          <Badge variant="outline">{t("parkThread")}</Badge>
        )}
        {!header.viewerIsGuest ? (
          <p className="text-sm text-muted-foreground">
            {t("threadWithGuest", { name: guestLabel })}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            {t("threadWithPark", { name: header.campgroundName })}
          </p>
        )}
      </div>

      <Card className="border-border/60 shadow-sm">
        <CardContent
          ref={scrollerRef}
          className="flex max-h-[min(32rem,70vh)] flex-col gap-3 overflow-y-auto p-4"
          onScroll={(event) => {
            const el = event.currentTarget;
            stickToBottomRef.current =
              el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          }}
        >
          {hasOlder ? (
            <div className="flex flex-col items-center gap-2">
              {olderError ? (
                <p className="text-sm text-destructive">{olderError}</p>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loadingOlder}
                aria-busy={loadingOlder || undefined}
                onClick={() => {
                  void handleLoadOlder();
                }}
              >
                {loadingOlder ? t("loadingOlder") : t("loadOlder")}
              </Button>
            </div>
          ) : null}
          {messages.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("noMessages")}</p>
          ) : (
            <ol className="space-y-3">
              {messages.map((message) => {
                const mine = header.viewerIsGuest
                  ? message.senderIsGuest
                  : !message.senderIsGuest;
                return (
                  <li
                    key={message.id}
                    className={cn("flex", mine ? "justify-end" : "justify-start")}
                  >
                    <div
                      className={cn(
                        "max-w-[85%] rounded-2xl px-3 py-2 text-sm shadow-sm sm:max-w-[75%]",
                        mine
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-foreground",
                      )}
                    >
                      <p className="whitespace-pre-wrap break-words">
                        {message.body}
                      </p>
                      <time
                        dateTime={message.createdAt}
                        className={cn(
                          "mt-1 block text-[11px]",
                          mine
                            ? "text-primary-foreground/80"
                            : "text-muted-foreground",
                        )}
                      >
                        {formatCanadianDateTime(
                          locale,
                          new Date(message.createdAt),
                          {
                            year: "numeric",
                            month: "short",
                            day: "numeric",
                            hour: "numeric",
                            minute: "2-digit",
                            timeZone: "UTC",
                            timeZoneName: "short",
                          },
                        )}
                      </time>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
          <div ref={endRef} />
        </CardContent>
      </Card>

      <MessageComposer
        submitLabel={t("sendCta")}
        pendingLabel={t("sending")}
        placeholder={
          header.viewerIsGuest
            ? t("composerPlaceholder")
            : t("composerReplyPlaceholder")
        }
        onSubmit={async (body) => {
          const result = await postMessageAction({
            threadId: header.id,
            campgroundId: header.campgroundId,
            body,
          });
          if (!result.success) {
            return {
              ok: false,
              error: translateErrorCode(
                result.errorCode,
                tErrors,
                t("sendFailed"),
              ),
            };
          }
          stickToBottomRef.current = true;
          const cursor = lastMessageCursor(messagesRef.current);
          const refreshed = await pollMessageThreadAction({
            threadId: header.id,
            afterCreatedAt: cursor?.createdAt ?? null,
            afterId: cursor?.id ?? null,
          });
          if (refreshed.success) {
            const merged = mergeThreadMessages(
              messagesRef.current,
              refreshed.data,
            );
            messagesRef.current = merged;
            setMessages(merged);
            await markRenderedRead(merged);
          } else {
            router.refresh();
          }
          return { ok: true };
        }}
      />
    </div>
  );
}

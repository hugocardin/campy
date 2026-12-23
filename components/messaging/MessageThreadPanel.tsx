"use client";

import {
  markMessageThreadReadAction,
  pollMessageThreadAction,
  postMessageAction,
} from "@/app/actions/messages";
import MessageComposer from "@/components/messaging/MessageComposer";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { translateErrorCode } from "@/lib/errors";
import { formatCanadianDateTime } from "@/lib/format-locale";
import {
  MESSAGE_POLL_MS,
  lastMessageCursor,
  mergeThreadMessages,
  type MessageThreadHeader,
  type MessageThreadMessage,
} from "@/lib/messaging";
import { cn } from "@/lib/utils";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

type Props = {
  header: MessageThreadHeader;
  initialMessages: MessageThreadMessage[];
};

export default function MessageThreadPanel({ header, initialMessages }: Props) {
  const t = useTranslations("messaging");
  const tErrors = useTranslations("errors");
  const locale = useLocale();
  const [messages, setMessages] = useState(initialMessages);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void markMessageThreadReadAction(header.id);
  }, [header.id]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  useEffect(() => {
    let cancelled = false;

    async function poll() {
      if (document.visibilityState !== "visible") return;
      const cursor = lastMessageCursor(messages);
      const result = await pollMessageThreadAction({
        threadId: header.id,
        afterCreatedAt: cursor?.createdAt ?? null,
        afterId: cursor?.id ?? null,
      });
      if (cancelled || !result.success) return;
      if (result.data.length === 0) return;
      setMessages((current) => mergeThreadMessages(current, result.data));
      void markMessageThreadReadAction(header.id);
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
  }, [header.id, messages]);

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
        <CardContent className="flex max-h-[min(32rem,70vh)] flex-col gap-3 overflow-y-auto p-4">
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
                      <p
                        className={cn(
                          "mt-1 text-[11px]",
                          mine
                            ? "text-primary-foreground/80"
                            : "text-muted-foreground",
                        )}
                      >
                        {formatCanadianDateTime(locale, new Date(message.createdAt), {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                      </p>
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
          const refreshed = await pollMessageThreadAction({
            threadId: header.id,
            afterCreatedAt: lastMessageCursor(messages)?.createdAt ?? null,
            afterId: lastMessageCursor(messages)?.id ?? null,
          });
          if (refreshed.success) {
            setMessages((current) =>
              mergeThreadMessages(current, refreshed.data),
            );
          }
          return { ok: true };
        }}
      />
    </div>
  );
}

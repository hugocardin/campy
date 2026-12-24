"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Link } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";

type Props = {
  locale: string;
};

type CheckoutLink = {
  href: string;
  labelKey: "openCheckout" | "openMatchingSite";
};

function chatErrorKey(
  code: string,
): "xaiUnconfigured" | "dailyCap" | "capCheckFailed" | "chatFailed" {
  if (code.includes("xai_unconfigured")) return "xaiUnconfigured";
  if (code.includes("daily_cap")) return "dailyCap";
  if (code.includes("cap_check_failed")) return "capCheckFailed";
  return "chatFailed";
}

function collectCheckoutLinks(
  messages: { parts: { type: string; output?: unknown }[] }[],
): CheckoutLink[] {
  const links: CheckoutLink[] = [];
  const seen = new Set<string>();
  for (const message of messages) {
    for (const part of message.parts) {
      if (!part.type.startsWith("tool-")) continue;
      const output = part.output as
        | {
            checkoutHref?: unknown;
            pending?: unknown;
            available?: unknown;
          }
        | undefined;
      if (!output || typeof output.checkoutHref !== "string") continue;
      if (seen.has(output.checkoutHref)) continue;
      seen.add(output.checkoutHref);
      links.push({
        href: output.checkoutHref,
        labelKey: output.pending === true ? "openCheckout" : "openMatchingSite",
      });
    }
  }
  return links;
}

export default function GuestAssistantClient({ locale }: Props) {
  const t = useTranslations("campgrounds.guestAssistant");
  const [input, setInput] = useState("");
  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/guest-assistant/chat",
        body: { locale },
        fetch: async (input, init) => {
          const response = await fetch(input, init);
          if (!response.ok) {
            const payload = (await response.clone().json().catch(() => null)) as
              | { code?: string }
              | null;
            throw new Error(payload?.code ?? "chat_failed");
          }
          return response;
        },
      }),
    [locale],
  );

  const { messages, sendMessage, status, error, clearError } = useChat({
    transport,
  });
  const chatBusy = status === "submitted" || status === "streaming";
  const checkoutLinks = collectCheckoutLinks(messages);
  const chatErrorCode =
    error && "message" in error ? String(error.message) : "";

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">{t("hint")}</p>
        <div className="space-y-3" data-slot="guest-assistant-chat">
          {messages.map((message) => (
            <div key={message.id} className="rounded-lg bg-secondary/40 p-3 text-sm">
              <p className="mb-1 font-medium">
                {message.role === "user" ? t("you") : t("assistant")}
              </p>
              {message.parts.map((part, index) =>
                part.type === "text" ? <p key={index}>{part.text}</p> : null,
              )}
            </div>
          ))}
          {chatErrorCode ? (
            <p className="text-sm text-destructive">{t(chatErrorKey(chatErrorCode))}</p>
          ) : null}
          {checkoutLinks.length > 0 ? (
            <div className="space-y-2" data-slot="guest-assistant-checkout">
              <p className="text-sm font-medium">{t("checkoutTitle")}</p>
              <ul className="space-y-1 text-sm">
                {checkoutLinks.map((link) => (
                  <li key={link.href}>
                    <Link href={link.href} className="underline">
                      {t(link.labelKey)}
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="text-sm text-muted-foreground">{t("checkoutHint")}</p>
            </div>
          ) : null}
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const text = input.trim();
              if (!text) return;
              clearError();
              void sendMessage({ text }, { body: { locale } });
              setInput("");
            }}
          >
            <Input
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder={t("placeholder")}
              disabled={chatBusy}
            />
            <Button type="submit" disabled={chatBusy}>
              {t("send")}
            </Button>
          </form>
        </div>
      </CardContent>
    </Card>
  );
}

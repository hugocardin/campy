/**
 * #191 slice 2 new-message alert helpers (app side).
 * Edge Function: supabase/functions/send-message-alert
 */

import { routing } from "@/i18n/routing";

export const MESSAGE_ALERT_FUNCTION = "send-message-alert" as const;

export type MessageAlertLocale = "en" | "fr" | "es";

export type MessageAlertInvokeBody = {
  message_id: string;
  locale?: MessageAlertLocale;
};

/** Map next-intl locale → email template locale (default en). */
export function normalizeMessageAlertLocale(
  locale: string | null | undefined,
): MessageAlertLocale {
  if (locale === "fr") return "fr";
  if (locale === "es") return "es";
  if (locale === "en") return "en";
  const allowed = routing.locales as readonly string[];
  if (locale && allowed.includes(locale) && locale.startsWith("fr")) {
    return "fr";
  }
  if (locale && allowed.includes(locale) && locale.startsWith("es")) {
    return "es";
  }
  return "en";
}

export function buildMessageAlertInvokeBody(input: {
  messageId: string;
  locale?: string | null;
}): MessageAlertInvokeBody {
  const body: MessageAlertInvokeBody = {
    message_id: input.messageId,
  };
  if (input.locale === "en" || input.locale === "fr" || input.locale === "es") {
    body.locale = input.locale;
  }
  return body;
}

import type { NotificationLocale } from "@/lib/notifications/render";
import { normalizeNotificationLocale } from "@/lib/notifications/render";

/** Recipient stored locale if present; otherwise en. */
export function localeFromNotificationPreferences(
  notificationPreferences: unknown,
): NotificationLocale {
  if (
    notificationPreferences == null ||
    typeof notificationPreferences !== "object" ||
    Array.isArray(notificationPreferences)
  ) {
    return "en";
  }
  const prefs = notificationPreferences as Record<string, unknown>;
  const candidates = [prefs.locale, prefs.email_locale, prefs.preferred_locale];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      return normalizeNotificationLocale(candidate);
    }
  }
  return "en";
}

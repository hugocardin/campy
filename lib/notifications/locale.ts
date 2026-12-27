import type { NotificationLocale } from "@/lib/notifications/render";
import { normalizeNotificationLocale } from "@/lib/notifications/render";
import { resolveRecipientCommunicationLocale } from "@/lib/preferred-locale";

function localeFromPreferencesBag(
  notificationPreferences: unknown,
): string | null {
  if (
    notificationPreferences == null ||
    typeof notificationPreferences !== "object" ||
    Array.isArray(notificationPreferences)
  ) {
    return null;
  }
  const prefs = notificationPreferences as Record<string, unknown>;
  const candidates = [prefs.locale, prefs.email_locale, prefs.preferred_locale];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate;
    }
  }
  return null;
}

/**
 * Recipient language: profiles.preferred_locale, then booking
 * confirmation_locale, then the legacy prefs bag, then en.
 */
export function localeFromNotificationPreferences(
  notificationPreferences: unknown,
  extras?: {
    preferredLocale?: string | null;
    confirmationLocale?: string | null;
  },
): NotificationLocale {
  return resolveRecipientCommunicationLocale({
    preferredLocale: extras?.preferredLocale,
    confirmationLocale: extras?.confirmationLocale,
    fallbackLocale: localeFromPreferencesBag(notificationPreferences),
  });
}

export function normalizeStoredNotificationLocale(
  value: string | null | undefined,
): NotificationLocale {
  return normalizeNotificationLocale(value);
}

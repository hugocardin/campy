/**
 * Guest `profiles.notification_preferences` jsonb shape (B6).
 * Store prefs only — no email/push send wiring here.
 */

export const NOTIFICATION_PREF_EMAIL_BOOKING_UPDATES =
  "email_booking_updates" as const;

export type NotificationPreferences = {
  /** When true (default), guest wants booking-update emails. */
  email_booking_updates: boolean;
};

/** Missing / malformed key → true (opt-out model). */
export function parseEmailBookingUpdatesPref(raw: unknown): boolean {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    return true;
  }
  const value = (raw as Record<string, unknown>)[
    NOTIFICATION_PREF_EMAIL_BOOKING_UPDATES
  ];
  if (typeof value === "boolean") return value;
  return true;
}

export function toNotificationPreferences(
  raw: unknown,
): NotificationPreferences {
  return {
    email_booking_updates: parseEmailBookingUpdatesPref(raw),
  };
}

/** Merge one known key into existing jsonb (preserve unknown keys). */
export function mergeEmailBookingUpdatesPref(
  existing: unknown,
  emailBookingUpdates: boolean,
): Record<string, unknown> {
  const base =
    existing != null && typeof existing === "object" && !Array.isArray(existing)
      ? { ...(existing as Record<string, unknown>) }
      : {};
  return {
    ...base,
    [NOTIFICATION_PREF_EMAIL_BOOKING_UPDATES]: emailBookingUpdates,
  };
}

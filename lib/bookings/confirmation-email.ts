/**
 * D7 booking confirmation email helpers (app side).
 * Edge Function: supabase/functions/send-booking-confirmation
 */

import { routing } from "@/i18n/routing";

export const BOOKING_CONFIRMATION_FUNCTION =
  "send-booking-confirmation" as const;

export type BookingConfirmationLocale = "en-CA" | "fr-CA";

export type BookingConfirmationInvokeBody = {
  booking_id: string;
  locale: BookingConfirmationLocale;
};

/** Map next-intl locale → email template locale (default en-CA). */
export function normalizeBookingConfirmationLocale(
  locale: string | null | undefined,
): BookingConfirmationLocale {
  if (locale === "fr-CA") return "fr-CA";
  if (locale === "en-CA") return "en-CA";
  const allowed = routing.locales as readonly string[];
  if (locale && allowed.includes(locale) && locale.startsWith("fr")) {
    return "fr-CA";
  }
  return "en-CA";
}

export function buildBookingConfirmationInvokeBody(input: {
  bookingId: string;
  locale?: string | null;
}): BookingConfirmationInvokeBody {
  return {
    booking_id: input.bookingId,
    locale: normalizeBookingConfirmationLocale(input.locale),
  };
}

/**
 * Guest emails we refuse to send to (soft-delete tombstones / placeholders).
 * Keep in sync with Edge Function `isSendableGuestEmail`.
 */
export function isSendableGuestEmail(
  email: string | null | undefined,
): email is string {
  if (email == null) return false;
  const trimmed = email.trim();
  if (!trimmed.includes("@")) return false;
  const lower = trimmed.toLowerCase();
  if (lower.endsWith(".invalid")) return false;
  return true;
}

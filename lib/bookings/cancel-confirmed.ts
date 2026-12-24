/**
 * Confirmed-booking cancel helpers (#233). Eligibility and reason parsing only.
 */

import { parkOpsTodayIsoDate } from "@/lib/park-ops-bookings";
import { resolveParkTimeZone } from "@/lib/park-timezone";

export const BOOKING_CANCEL_REASON_MAX = 500;

export const BOOKING_CANCEL_ACTOR_ROLES = [
  "guest",
  "owner",
  "admin",
  "platform_admin",
] as const;
export type BookingCancelActorRole =
  (typeof BOOKING_CANCEL_ACTOR_ROLES)[number];

export type BookingCancellationInfo = {
  actorRole: BookingCancelActorRole;
  reason: string | null;
  cancelledAt: string;
};

export function parseBookingCancelActorRole(
  value: unknown,
): BookingCancelActorRole | null {
  if (typeof value !== "string") return null;
  return (BOOKING_CANCEL_ACTOR_ROLES as readonly string[]).includes(value)
    ? (value as BookingCancelActorRole)
    : null;
}

export function parseBookingCancellationRow(
  raw: unknown,
): { bookingId: string; cancellation: BookingCancellationInfo } | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const row = raw as Record<string, unknown>;
  const bookingId =
    typeof row.booking_id === "string" ? row.booking_id : null;
  const actorRole = parseBookingCancelActorRole(row.actor_role);
  const cancelledAt =
    typeof row.created_at === "string" && row.created_at.trim() !== ""
      ? row.created_at
      : null;
  if (!bookingId || !actorRole || !cancelledAt) return undefined;
  const reason =
    typeof row.reason === "string" && row.reason.trim() !== ""
      ? row.reason.trim()
      : null;
  return {
    bookingId,
    cancellation: { actorRole, reason, cancelledAt },
  };
}

/** Confirmed stay whose check-in date has not passed in the park timezone. */
export function isConfirmedBookingCancellable(
  booking: { status: string; checkIn: string },
  parkToday: string,
): boolean {
  return booking.status === "confirmed" && booking.checkIn >= parkToday;
}

export function parkTodayForCancel(
  timeZone: string | null | undefined,
  instant = new Date(),
): string {
  return parkOpsTodayIsoDate(resolveParkTimeZone(timeZone), instant);
}

export function normalizeParkCancelReason(
  value: unknown,
): { ok: true; reason: string } | { ok: false; reason: "required" | "too_long" } {
  if (typeof value !== "string") return { ok: false, reason: "required" };
  const reason = value.trim();
  if (reason === "") return { ok: false, reason: "required" };
  if (reason.length > BOOKING_CANCEL_REASON_MAX) {
    return { ok: false, reason: "too_long" };
  }
  return { ok: true, reason };
}

export function isParkCancelledByPark(
  cancellation: BookingCancellationInfo | null | undefined,
): boolean {
  return cancellation != null && cancellation.actorRole !== "guest";
}

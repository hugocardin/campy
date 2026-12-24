/**
 * Booking lifecycle lookup (`booking_statuses.name`).
 * Resolve status by name — do not hardcode `status_id` integers.
 *
 * MVP set (Phase D/F): pending → confirmed; cancelled / refunded.
 * renewal_hold is a seasonal returning-guest hold (#193). It does not use
 * the 30-minute pending hold timer.
 * Extra states (payment_failed, expired, completed, …) deferred.
 * no_show is a pay-at-park mark (#231) and frees the remaining nights.
 */

export const BOOKING_STATUS_NAMES = [
  "pending",
  "confirmed",
  "cancelled",
  "refunded",
  "renewal_hold",
  "no_show",
] as const;

export type BookingStatusName = (typeof BOOKING_STATUS_NAMES)[number];

const NAME_SET = new Set<string>(BOOKING_STATUS_NAMES);

export function isBookingStatusName(
  value: string,
): value is BookingStatusName {
  return NAME_SET.has(value);
}

export function parseBookingStatusName(
  value: unknown,
): BookingStatusName | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toLowerCase();
  if (isBookingStatusName(trimmed)) return trimmed;
  return undefined;
}

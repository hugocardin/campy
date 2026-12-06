/**
 * Guest booking-email preference (B6).
 * Stored as `profiles.email_booking_updates` boolean (default true).
 */

/** Missing / non-boolean → true (opt-out model). */
export function parseEmailBookingUpdates(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  return true;
}

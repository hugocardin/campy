/**
 * Pending booking hold helpers (#82).
 * TTL (30 min) and max open pending (3) live in SQL
 * (`bookings_pending_hold_guard`) — do not duplicate here until the UI needs them.
 */

/** Default batch size for `cancel_expired_booking_holds`. */
export const CANCEL_EXPIRED_HOLDS_LIMIT = 500;

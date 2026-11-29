/**
 * Pending booking hold constants (#82).
 * Keep in sync with `bookings_pending_hold_guard` in
 * `supabase/migrations/20261129005356_bookings_pending_hold_ttl.sql`.
 */

/** Default pending hold TTL when create RPC omits `hold_expires_at`. */
export const PENDING_HOLD_TTL_MINUTES = 30;

/** Max open (pending) holds per guest before U0002 / DB_TOO_MANY_PENDING_HOLDS. */
export const MAX_OPEN_PENDING_HOLDS_PER_USER = 3;

/** Default batch size for `cancel_expired_booking_holds`. */
export const CANCEL_EXPIRED_HOLDS_LIMIT = 500;

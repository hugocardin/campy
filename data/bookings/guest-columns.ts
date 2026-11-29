import "server-only";

/**
 * Columns granted to `authenticated` on `public.bookings`
 * (`20261128234324_bookings_rls_select_columns` + `hold_expires_at` in
 * `20261129005356_bookings_pending_hold_ttl`). Omits `commission_amount`
 * and Stripe ids. PostgREST `select('*')` fails when any column is ungranted —
 * always list columns from this allow-list (or a subset).
 */
export const BOOKING_GUEST_COLUMNS = [
  "id",
  "user_id",
  "site_id",
  "check_in",
  "check_out",
  "nights",
  "total_price",
  "status_id",
  "hold_expires_at",
  "created_at",
  "updated_at",
] as const;

export type BookingGuestColumn = (typeof BOOKING_GUEST_COLUMNS)[number];

/** Safe column for head/count queries (must stay in BOOKING_GUEST_COLUMNS). */
export const BOOKING_COUNT_COLUMN = "id" satisfies BookingGuestColumn;

/** Comma-joined select list for Supabase `.select(...)`. */
export const BOOKING_GUEST_SELECT = BOOKING_GUEST_COLUMNS.join(",");

import "server-only";

/**
 * Columns granted to `authenticated` on `public.bookings`
 * (`20261128234324_bookings_rls_select_columns` + hold columns in
 * `20261129005356` / `20261129011331_bookings_pending_since` +
 * `guest_count`, and #162 party snapshot columns `adult_count`,
 * `child_ages`, `age_bands_snapshot`, and #165 `pet_count`,
 * `pet_fee_snapshot`). Omits `commission_amount`, Stripe ids,
 * D7/#93 confirmation email columns (`confirmation_email_sent_at`,
 * `confirmation_email_claimed_at`, `confirmation_locale`,
 * `confirmation_email_attempt_count`, `confirmation_email_last_error`,
 * `confirmation_email_last_attempt_at`), and #143 pricing snapshots
 * (`price_base_snapshot`, `pricing_rules_snapshot` — server-owned for
 * occupancy DEFINER). PostgREST `select('*')` fails when any column is
 * ungranted — always list columns from this allow-list (or a subset).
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
  "pending_since",
  "guest_count",
  "adult_count",
  "child_ages",
  "age_bands_snapshot",
  "pet_count",
  "pet_fee_snapshot",
  "stay_type",
  "season_id",
  "payment_mode",
  "plan_code",
  "deposit_amount",
  "amount_due_at_park",
  "paid_at_park_at",
  "deposit_refund_due",
  "created_at",
  "updated_at",
] as const;

export type BookingGuestColumn = (typeof BOOKING_GUEST_COLUMNS)[number];

/** Safe column for head/count queries (must stay in BOOKING_GUEST_COLUMNS). */
export const BOOKING_COUNT_COLUMN = "id" satisfies BookingGuestColumn;

/** Comma-joined select list for Supabase `.select(...)`. */
export const BOOKING_GUEST_SELECT = BOOKING_GUEST_COLUMNS.join(",");

-- #55 review: hide commission + Stripe columns from authenticated PostgREST.
-- Matches guest_no_commission precedent. Owner/admin still use service_role or
-- future RPCs for those fields. Idempotent.
-- App must list columns explicitly (see data/bookings/guest-columns.ts);
-- PostgREST select('*') fails when any column is ungranted.

BEGIN;

REVOKE ALL ON TABLE public.bookings FROM anon, authenticated;

GRANT SELECT (
  id,
  user_id,
  site_id,
  check_in,
  check_out,
  nights,
  total_price,
  status_id,
  created_at,
  updated_at
) ON TABLE public.bookings TO authenticated;

COMMENT ON TABLE public.bookings IS
  'Guest reservations. RLS (#55): own-row / park-owner / platform_admin SELECT; anon revoked; no client write grants (Phase D RPC). Authenticated SELECT columns omit commission_amount + Stripe ids. FK user_id → profiles ON DELETE RESTRICT.';

COMMIT;

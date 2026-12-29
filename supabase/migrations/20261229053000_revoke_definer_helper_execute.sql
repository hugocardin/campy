-- Issue 198: revoke client EXECUTE on five SECURITY DEFINER helpers that
-- are only called from other SECURITY DEFINER SQL. Original migrations
-- revoked PUBLIC, and the pay-at-park helpers granted authenticated plus
-- service_role, but Supabase default privileges still left anon and
-- authenticated with EXECUTE. No guest or signed-in app caller needs these
-- RPCs. Nested calls from SECURITY DEFINER functions and triggers run as
-- the owner.
--
-- Callers, all SECURITY DEFINER:
--   * campground_local_date(uuid): seasonal_renewal_hold_is_live,
--     release_expired_seasonal_renewal_holds,
--     release_expired_seasonal_renewal_holds_for_site,
--     rollover_seasonal_renewals, campground_has_shared_turnover_day.
--   * seasonal_renewal_hold_is_live(uuid): seasonal_window_is_free,
--     site_has_turnover_conflict, bookings_refuse_same_day_turnover,
--     site_availability_blocks_refuse_live_bookings,
--     campground_has_shared_turnover_day, campground_occupancy_by_site,
--     confirm_seasonal_renewal, create_seasonal_booking,
--     list_seasonal_roster, rollover_seasonal_renewals,
--     _campy_booking_site_move_block_reason,
--     _campy_preview_bulk_availability, search_private.site_stay_is_free.
--   * seasonal_window_is_free(uuid, date, date): seasonal_site_is_available.
--   * campy_booking_payment_amounts(text, text, numeric, text):
--     create_booking, create_seasonal_booking, move_booking_site.
--   * campy_plan_commission(text, text, numeric):
--     campy_booking_payment_amounts.
-- App code mirrors campy_plan_commission and seasonal_renewal_hold_is_live
-- in TypeScript and does not call these RPCs. No RLS policy or view
-- references them.
-- Keep service_role. Leave issue 198 open. Apply after merge. Do not
-- apply to shared/live Supabase from this PR.

BEGIN;

REVOKE ALL ON FUNCTION public.campground_local_date(uuid)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.campground_local_date(uuid)
  FROM anon;
REVOKE ALL ON FUNCTION public.campground_local_date(uuid)
  FROM authenticated;
GRANT EXECUTE ON FUNCTION public.campground_local_date(uuid)
  TO service_role;

COMMENT ON FUNCTION public.campground_local_date(uuid) IS
  'Park-local calendar date for one campground (#193/#199). SECURITY DEFINER. '
  'EXECUTE service_role only; anon and authenticated revoked (#198). '
  'seasonal_renewal_hold_is_live, the renewal-hold sweeps, '
  'rollover_seasonal_renewals, and campground_has_shared_turnover_day call '
  'this helper as the owner.';

REVOKE ALL ON FUNCTION public.seasonal_renewal_hold_is_live(uuid)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.seasonal_renewal_hold_is_live(uuid)
  FROM anon;
REVOKE ALL ON FUNCTION public.seasonal_renewal_hold_is_live(uuid)
  FROM authenticated;
GRANT EXECUTE ON FUNCTION public.seasonal_renewal_hold_is_live(uuid)
  TO service_role;

COMMENT ON FUNCTION public.seasonal_renewal_hold_is_live(uuid) IS
  'True when a renewal_hold booking is still live on the park-local date '
  '(#193). SECURITY DEFINER. EXECUTE service_role only; anon and '
  'authenticated revoked (#198). Seasonal availability, occupancy, roster, '
  'booking guards, and rollover call this helper as the owner.';

REVOKE ALL ON FUNCTION public.seasonal_window_is_free(uuid, date, date)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.seasonal_window_is_free(uuid, date, date)
  FROM anon;
REVOKE ALL ON FUNCTION public.seasonal_window_is_free(uuid, date, date)
  FROM authenticated;
GRANT EXECUTE ON FUNCTION public.seasonal_window_is_free(uuid, date, date)
  TO service_role;

COMMENT ON FUNCTION public.seasonal_window_is_free(uuid, date, date) IS
  'True when a seasonal window is free. Honors campground same_day_turnover '
  '(#236). SECURITY DEFINER. EXECUTE service_role only; anon and '
  'authenticated revoked (#198). seasonal_site_is_available calls this '
  'helper as the owner.';

REVOKE ALL ON FUNCTION public.campy_plan_commission(text, text, numeric)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.campy_plan_commission(text, text, numeric)
  FROM anon;
REVOKE ALL ON FUNCTION public.campy_plan_commission(text, text, numeric)
  FROM authenticated;
GRANT EXECUTE ON FUNCTION public.campy_plan_commission(text, text, numeric)
  TO service_role;

COMMENT ON FUNCTION public.campy_plan_commission(text, text, numeric) IS
  'Campy cut for a stay (#231): 0 when the plan commission percent is 0; '
  'otherwise max(round(total × percent, 2), minimum fee), capped at the stay '
  'total. SECURITY DEFINER. EXECUTE service_role only; anon and authenticated '
  'revoked (#198). campy_booking_payment_amounts calls this helper as the '
  'owner.';

REVOKE ALL ON FUNCTION public.campy_booking_payment_amounts(text, text, numeric, text)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.campy_booking_payment_amounts(text, text, numeric, text)
  FROM anon;
REVOKE ALL ON FUNCTION public.campy_booking_payment_amounts(text, text, numeric, text)
  FROM authenticated;
GRANT EXECUTE ON FUNCTION public.campy_booking_payment_amounts(text, text, numeric, text)
  TO service_role;

COMMENT ON FUNCTION public.campy_booking_payment_amounts(text, text, numeric, text) IS
  'Commission, online deposit, and amount due at the park for one stay (#231). '
  'SECURITY DEFINER. EXECUTE service_role only; anon and authenticated revoked '
  '(#198). create_booking, create_seasonal_booking, and move_booking_site call '
  'this helper as the owner.';

COMMIT;

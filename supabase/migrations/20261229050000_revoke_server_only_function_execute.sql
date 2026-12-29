-- Issue 198: revoke client EXECUTE on two server-only SECURITY DEFINER
-- helpers. Both migrations revoked PUBLIC and granted service_role, but
-- Supabase default privileges still left anon and authenticated with
-- EXECUTE. No signed-in or guest caller needs these RPCs:
--   * release_expired_seasonal_renewal_holds(integer) is the cron/server
--     sweep. The app calls it with the service-role client. Nested calls
--     from SECURITY DEFINER RPCs such as rollover_seasonal_renewals run
--     as the owner.
--   * _campy_cancel_deposit_refundable(bookings, text) is an internal
--     helper used only from the SECURITY DEFINER cancel RPCs.
-- Keep service_role. Leave issue 198 open. Apply after merge. Do not
-- apply to shared/live Supabase from this PR. Latest main migration is
-- 20261227020000_preferred_locale.sql.

BEGIN;

REVOKE ALL ON FUNCTION public.release_expired_seasonal_renewal_holds(integer)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.release_expired_seasonal_renewal_holds(integer)
  FROM anon;
REVOKE ALL ON FUNCTION public.release_expired_seasonal_renewal_holds(integer)
  FROM authenticated;
GRANT EXECUTE ON FUNCTION public.release_expired_seasonal_renewal_holds(integer)
  TO service_role;

COMMENT ON FUNCTION public.release_expired_seasonal_renewal_holds(integer) IS
  'Cancel seasonal renewal holds whose park-local date is on or after the '
  'season renewal deadline (#193). SECURITY DEFINER. EXECUTE service_role '
  'only; anon and authenticated revoked (#198). Cron uses the service-role '
  'client. Nested DEFINER callers such as rollover_seasonal_renewals run as '
  'the owner.';

REVOKE ALL ON FUNCTION public._campy_cancel_deposit_refundable(public.bookings, text)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_cancel_deposit_refundable(public.bookings, text)
  FROM anon;
REVOKE ALL ON FUNCTION public._campy_cancel_deposit_refundable(public.bookings, text)
  FROM authenticated;
GRANT EXECUTE ON FUNCTION public._campy_cancel_deposit_refundable(public.bookings, text)
  TO service_role;

COMMENT ON FUNCTION public._campy_cancel_deposit_refundable(public.bookings, text) IS
  'Pay-at-park deposit refund flag (#231). Park cancel is always refundable. '
  'Guest cancel is refundable only inside the country grace window and when '
  'check-in is more than min days away. SECURITY DEFINER. EXECUTE service_role '
  'only; anon and authenticated revoked (#198). cancel_my_confirmed_booking '
  'and park_cancel_confirmed_booking call this helper as the owner.';

COMMIT;

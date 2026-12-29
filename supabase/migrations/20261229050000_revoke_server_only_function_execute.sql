-- Issue 198: revoke client EXECUTE on four server-only SECURITY DEFINER
-- helpers. The original migrations revoked PUBLIC (and, for three of them,
-- granted service_role), but Supabase default privileges still left anon
-- and authenticated with EXECUTE. No signed-in or guest caller needs these
-- RPCs:
--   * release_expired_seasonal_renewal_holds(integer) is the cron/server
--     sweep. The app calls it with the service-role client. Nested calls
--     from SECURITY DEFINER RPCs such as rollover_seasonal_renewals run
--     as the owner.
--   * _campy_cancel_deposit_refundable(bookings, text) is an internal
--     helper used only from the SECURITY DEFINER cancel RPCs.
--   * release_expired_seasonal_renewal_holds_for_site(uuid) cancels
--     past-deadline renewal holds on one site. Every caller is SECURITY
--     DEFINER: bookings_seasonal_guard,
--     site_availability_blocks_refuse_live_bookings,
--     confirm_seasonal_renewal, and create_seasonal_booking.
--   * seasonal_effective_rate(uuid, uuid) returns the season-total rate.
--     Guest search, the guest seasonal view, create_seasonal_booking, and
--     rollover_seasonal_renewals call it from SECURITY DEFINER functions.
-- Keep service_role. Leave issue 198 open. Apply after merge. Do not
-- apply to shared/live Supabase from this PR.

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

REVOKE ALL ON FUNCTION public.release_expired_seasonal_renewal_holds_for_site(uuid)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.release_expired_seasonal_renewal_holds_for_site(uuid)
  FROM anon;
REVOKE ALL ON FUNCTION public.release_expired_seasonal_renewal_holds_for_site(uuid)
  FROM authenticated;
GRANT EXECUTE ON FUNCTION public.release_expired_seasonal_renewal_holds_for_site(uuid)
  TO service_role;

COMMENT ON FUNCTION public.release_expired_seasonal_renewal_holds_for_site(uuid) IS
  'Cancel past-deadline seasonal renewal holds on one site (#193). SECURITY '
  'DEFINER. EXECUTE service_role only; anon and authenticated revoked (#198). '
  'bookings_seasonal_guard, site_availability_blocks_refuse_live_bookings, '
  'confirm_seasonal_renewal, and create_seasonal_booking call this helper as '
  'the owner.';

REVOKE ALL ON FUNCTION public.seasonal_effective_rate(uuid, uuid)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.seasonal_effective_rate(uuid, uuid)
  FROM anon;
REVOKE ALL ON FUNCTION public.seasonal_effective_rate(uuid, uuid)
  FROM authenticated;
GRANT EXECUTE ON FUNCTION public.seasonal_effective_rate(uuid, uuid)
  TO service_role;

COMMENT ON FUNCTION public.seasonal_effective_rate(uuid, uuid) IS
  'Season-total rate for one site: site override, else site-type rate (#193). '
  'SECURITY DEFINER. EXECUTE service_role only; anon and authenticated revoked '
  '(#198). Seasonal search, list_guest_campground_seasonal, '
  'seasonal_site_is_available, create_seasonal_booking, and '
  'rollover_seasonal_renewals call this helper as the owner.';

COMMIT;

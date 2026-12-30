-- Issue 198: revoke anon EXECUTE on four park-ops SECURITY DEFINER RPCs.
-- Slice 1 revoked PUBLIC and granted authenticated plus service_role, but
-- Supabase default privileges still left anon with an explicit EXECUTE
-- grant. Each RPC already rejects non-managers through
-- can_manage_campground. Park operators call them from signed-in app code:
--   * confirm_seasonal_renewal(uuid)
--   * release_seasonal_renewal(uuid)
--   * rollover_seasonal_renewals(uuid, uuid)
--   * list_seasonal_roster(uuid)
-- Keep authenticated and service_role. Leave issue 198 open. Apply after
-- merge. Do not apply to shared/live Supabase from this PR.

BEGIN;

REVOKE ALL ON FUNCTION public.confirm_seasonal_renewal(uuid)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.confirm_seasonal_renewal(uuid)
  FROM anon;
GRANT EXECUTE ON FUNCTION public.confirm_seasonal_renewal(uuid)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.confirm_seasonal_renewal(uuid) IS
  'Confirm a live seasonal renewal hold (#193). SECURITY DEFINER. EXECUTE '
  'authenticated and service_role; anon revoked (#198). Rejects non-managers '
  'through can_manage_campground.';

REVOKE ALL ON FUNCTION public.release_seasonal_renewal(uuid)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.release_seasonal_renewal(uuid)
  FROM anon;
GRANT EXECUTE ON FUNCTION public.release_seasonal_renewal(uuid)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.release_seasonal_renewal(uuid) IS
  'Release a seasonal renewal hold (#193). SECURITY DEFINER. EXECUTE '
  'authenticated and service_role; anon revoked (#198). Rejects non-managers '
  'through can_manage_campground.';

REVOKE ALL ON FUNCTION public.rollover_seasonal_renewals(uuid, uuid)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rollover_seasonal_renewals(uuid, uuid)
  FROM anon;
GRANT EXECUTE ON FUNCTION public.rollover_seasonal_renewals(uuid, uuid)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.rollover_seasonal_renewals(uuid, uuid) IS
  'Create renewal holds for the next season from the most recent prior '
  'season (#193). SECURITY DEFINER. EXECUTE authenticated and service_role; '
  'anon revoked (#198). Rejects non-managers through can_manage_campground.';

REVOKE ALL ON FUNCTION public.list_seasonal_roster(uuid)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_seasonal_roster(uuid)
  FROM anon;
GRANT EXECUTE ON FUNCTION public.list_seasonal_roster(uuid)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.list_seasonal_roster(uuid) IS
  'List seasonal bookings for one season (#193). SECURITY DEFINER. EXECUTE '
  'authenticated and service_role; anon revoked (#198). Rejects non-managers '
  'through can_manage_campground.';

COMMIT;

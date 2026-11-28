-- Harden public.bookings before Phase D writes (#55).
--
-- Live before this migration:
--   * RLS off, no policies
--   * wide anon/authenticated table grants (incl. INSERT/UPDATE/DELETE/TRUNCATE)
--   * user_id NOT NULL already, but no FK to profiles/auth.users
--   * empty bookings table (safe to add FK)
--
-- Intent:
--   * FK user_id → profiles(id) ON DELETE RESTRICT (preserve booking history;
--     hard-delete of auth users with bookings will fail — anonymize/soft-delete later)
--   * CHECK (check_out > check_in)
--   * Enable RLS; revoke ALL from anon; authenticated SELECT only
--   * Guest/owner/admin writes are NOT granted here — Phase D uses SECURITY DEFINER
--     RPC / service_role so clients cannot set price, status, Stripe, or grief
--     currency lock via raw PostgREST INSERT
--   * Own-row SELECT; park-owner SELECT via my_owned_site_ids(); platform_admin SELECT
--
-- Idempotent: named DROP POLICY IF EXISTS only (does not wipe later Phase E policies).

BEGIN;

-- ---------------------------------------------------------------------------
-- Schema: user_id NOT NULL + FK → profiles; date sanity
-- ---------------------------------------------------------------------------
ALTER TABLE public.bookings
  ALTER COLUMN user_id SET NOT NULL;

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_user_id_fkey;

ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES public.profiles (id)
  ON DELETE RESTRICT;

COMMENT ON COLUMN public.bookings.user_id IS
  'Guest who made the booking. NOT NULL; FK → profiles(id) ON DELETE RESTRICT (#55). Intentional: hard-deleting a profile/user with bookings fails — anonymize or soft-delete instead.';

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_dates_chk;

ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_dates_chk
  CHECK (check_out > check_in);

COMMENT ON CONSTRAINT bookings_dates_chk ON public.bookings IS
  'Stay must be at least one night. Overlap / double-booking EXCLUDE deferred to Phase D write PR (#55).';

-- ---------------------------------------------------------------------------
-- Helper: sites owned by JWT user (set-returning; one lookup per statement)
-- Kept in public like is_platform_admin() so RLS policies can EXECUTE without
-- opening the private schema to authenticated.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.my_owned_site_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT s.id
  FROM public.sites AS s
  INNER JOIN public.campgrounds AS c ON c.id = s.campground_id
  WHERE c.owner_id = (SELECT auth.uid());
$$;

REVOKE ALL ON FUNCTION public.my_owned_site_ids() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.my_owned_site_ids() FROM anon;
GRANT EXECUTE ON FUNCTION public.my_owned_site_ids() TO authenticated;

COMMENT ON FUNCTION public.my_owned_site_ids() IS
  'Site ids for campgrounds owned by auth.uid(). SECURITY DEFINER for bookings RLS owner SELECT (#55 / Phase E stub).';

-- ---------------------------------------------------------------------------
-- RLS policies (SELECT only for client roles)
-- ---------------------------------------------------------------------------
ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS bookings_select_own ON public.bookings;
DROP POLICY IF EXISTS bookings_insert_own ON public.bookings;
DROP POLICY IF EXISTS bookings_update_own ON public.bookings;
DROP POLICY IF EXISTS bookings_select_park_owner ON public.bookings;
DROP POLICY IF EXISTS bookings_select_platform_admin ON public.bookings;
DROP POLICY IF EXISTS bookings_insert_platform_admin ON public.bookings;
DROP POLICY IF EXISTS bookings_update_platform_admin ON public.bookings;
DROP POLICY IF EXISTS bookings_delete_platform_admin ON public.bookings;
-- Legacy helper/policy names from early #55 draft (if present)
DROP POLICY IF EXISTS bookings_select_own_row ON public.bookings;

CREATE POLICY bookings_select_own ON public.bookings
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

CREATE POLICY bookings_select_park_owner ON public.bookings
  FOR SELECT TO authenticated
  USING (site_id IN (SELECT public.my_owned_site_ids()));

CREATE POLICY bookings_select_platform_admin ON public.bookings
  FOR SELECT TO authenticated
  USING ((SELECT public.is_platform_admin()));

-- ---------------------------------------------------------------------------
-- Grants: revoke anon entirely; authenticated SELECT only
-- ---------------------------------------------------------------------------
REVOKE ALL ON TABLE public.bookings FROM anon, authenticated;

GRANT SELECT ON TABLE public.bookings TO authenticated;
-- No INSERT/UPDATE/DELETE for authenticated. Phase D writes via RPC / service_role.
-- service_role unchanged (bypass RLS for trusted server paths).

COMMENT ON TABLE public.bookings IS
  'Guest reservations. RLS (#55): own-row / park-owner / platform_admin SELECT; anon revoked; no client write grants (Phase D RPC). FK user_id → profiles ON DELETE RESTRICT.';

COMMIT;

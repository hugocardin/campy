-- Harden public.bookings before Phase D writes (#55).
--
-- Live before this migration:
--   * RLS off, no policies
--   * wide anon/authenticated table grants (incl. INSERT/UPDATE/DELETE/TRUNCATE)
--   * user_id NOT NULL already, but no FK to profiles/auth.users
--   * empty bookings table (safe to add FK)
--
-- Intent:
--   * FK user_id → profiles(id) ON DELETE RESTRICT (profiles already → auth.users)
--   * Enable RLS; revoke ALL from anon; least-privilege authenticated grants
--   * Guest own-row SELECT/INSERT/UPDATE (user_id = auth.uid())
--   * Park-owner SELECT via campgrounds.owner_id (Phase E stub)
--   * platform_admin full CRUD via is_platform_admin()
--   * No DELETE for guests/owners (cancel via status UPDATE later)
--
-- Idempotent: safe to re-run (drops/recreates policies + helper).

BEGIN;

-- ---------------------------------------------------------------------------
-- Schema: user_id NOT NULL + FK → profiles (preserves history on user delete)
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
  'Guest who made the booking. NOT NULL; FK → profiles(id) ON DELETE RESTRICT (#55).';

-- ---------------------------------------------------------------------------
-- Helper: JWT user owns the park that contains this site
-- SECURITY DEFINER so inactive-park owners still match under campgrounds RLS
-- (authenticated SELECT on campgrounds is active OR platform_admin only).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_site_park_owner(p_site_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.sites AS s
    INNER JOIN public.campgrounds AS c ON c.id = s.campground_id
    WHERE s.id = p_site_id
      AND c.owner_id = (SELECT auth.uid())
  );
$$;

REVOKE ALL ON FUNCTION public.is_site_park_owner(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_site_park_owner(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.is_site_park_owner(uuid) TO authenticated;

COMMENT ON FUNCTION public.is_site_park_owner(uuid) IS
  'True when auth.uid() is campgrounds.owner_id for the site. SECURITY DEFINER for bookings RLS owner SELECT (#55 / Phase E stub).';

-- ---------------------------------------------------------------------------
-- RLS policies
-- ---------------------------------------------------------------------------
ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'bookings'
  LOOP
    RAISE NOTICE 'Dropping policy public.bookings : %', pol.policyname;
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.bookings', pol.policyname);
  END LOOP;
END $$;

-- Guest: own rows
CREATE POLICY bookings_select_own ON public.bookings
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

CREATE POLICY bookings_insert_own ON public.bookings
  FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));

CREATE POLICY bookings_update_own ON public.bookings
  FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

-- Park owner: SELECT bookings on their sites (Phase E stub; no writes yet)
CREATE POLICY bookings_select_park_owner ON public.bookings
  FOR SELECT TO authenticated
  USING ((SELECT public.is_site_park_owner(site_id)));

-- Platform admin: full CRUD
CREATE POLICY bookings_select_platform_admin ON public.bookings
  FOR SELECT TO authenticated
  USING ((SELECT public.is_platform_admin()));

CREATE POLICY bookings_insert_platform_admin ON public.bookings
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_platform_admin()));

CREATE POLICY bookings_update_platform_admin ON public.bookings
  FOR UPDATE TO authenticated
  USING ((SELECT public.is_platform_admin()))
  WITH CHECK ((SELECT public.is_platform_admin()));

CREATE POLICY bookings_delete_platform_admin ON public.bookings
  FOR DELETE TO authenticated
  USING ((SELECT public.is_platform_admin()));

-- ---------------------------------------------------------------------------
-- Grants: revoke anon entirely; authenticated least privilege
-- ---------------------------------------------------------------------------
REVOKE ALL ON TABLE public.bookings FROM anon, authenticated;

GRANT SELECT, INSERT, UPDATE ON TABLE public.bookings TO authenticated;
-- No DELETE / TRUNCATE / REFERENCES / TRIGGER for authenticated.
-- service_role unchanged (bypass RLS for trusted server paths).

COMMENT ON TABLE public.bookings IS
  'Guest reservations. RLS (#55): own-row SELECT/INSERT/UPDATE; park-owner SELECT; platform_admin CRUD; anon revoked. FK user_id → profiles.';

COMMIT;

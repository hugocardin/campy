-- D4 review (#86): harden site_availability_blocks.
-- - Always stamp created_by from auth.uid(); INVOKER trigger
-- - Owner SELECT-only (writes wait for Phase E UI)
-- - site_dates_blocked fail-closed; EXECUTE service_role only
-- - Max nights CHECK; block↔booking mutual exclusion + per-site lock
-- Idempotent. Apply after 20261129211038.

BEGIN;

-- ---------------------------------------------------------------------------
-- Max nights CHECK (keep in sync with SITE_AVAILABILITY_MAX_NIGHTS in app)
-- ---------------------------------------------------------------------------
ALTER TABLE public.site_availability_blocks
  DROP CONSTRAINT IF EXISTS site_availability_blocks_max_nights_chk;

ALTER TABLE public.site_availability_blocks
  ADD CONSTRAINT site_availability_blocks_max_nights_chk
  CHECK ((ends_on - starts_on) <= 1096);

COMMENT ON CONSTRAINT site_availability_blocks_max_nights_chk
  ON public.site_availability_blocks IS
  'Cap one block at 1096 nights (~3y). Matches lib SITE_AVAILABILITY_MAX_NIGHTS (#86).';

-- ---------------------------------------------------------------------------
-- created_by: always overwrite on INSERT; INVOKER (only auth.uid/now)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.site_availability_blocks_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Always stamp caller; service_role / no JWT → NULL (system).
    NEW.created_by := (SELECT auth.uid());
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  NEW.created_by := OLD.created_by;
  NEW.created_at := OLD.created_at;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.site_availability_blocks_before_write() IS
  'BEFORE INSERT/UPDATE: stamp created_by from auth.uid() (always on INSERT; #86); '
  'preserve created_*; refresh updated_at. SECURITY INVOKER.';

COMMENT ON COLUMN public.site_availability_blocks.created_by IS
  'Profile that created the block. Always set from auth.uid() on INSERT (#86); '
  'NULL when inserted without a JWT (service_role/system). Clients cannot spoof.';

-- ---------------------------------------------------------------------------
-- Per-site lock shared by block writes and booking↔block checks (D5)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._campy_lock_site_availability(p_site_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF p_site_id IS NULL THEN
    RAISE EXCEPTION 'site id required for availability lock'
      USING ERRCODE = '22023';
  END IF;
  -- Two-int advisory xact lock keyed by site (released at COMMIT/ROLLBACK).
  PERFORM pg_advisory_xact_lock(
    hashtext('campy_site_avail'),
    hashtext(p_site_id::text)
  );
END;
$$;

REVOKE ALL ON FUNCTION public._campy_lock_site_availability(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_lock_site_availability(uuid) FROM anon;
REVOKE ALL ON FUNCTION public._campy_lock_site_availability(uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public._campy_lock_site_availability(uuid) TO service_role;

COMMENT ON FUNCTION public._campy_lock_site_availability(uuid) IS
  'Transaction-scoped advisory lock for site availability vs bookings (#86). '
  'Triggers call it; D5 create RPC should call it before check+INSERT. '
  'service_role / DEFINER callers only.';

-- ---------------------------------------------------------------------------
-- Block write must not overlap live pending/confirmed bookings
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.site_availability_blocks_refuse_live_bookings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_pending int;
  v_confirmed int;
BEGIN
  PERFORM public._campy_lock_site_availability(NEW.site_id);

  v_pending := public._campy_booking_status_id('pending');
  v_confirmed := public._campy_booking_status_id('confirmed');

  IF EXISTS (
    SELECT 1
    FROM public.bookings AS b
    WHERE b.site_id = NEW.site_id
      AND b.status_id IN (v_pending, v_confirmed)
      AND daterange(b.check_in, b.check_out, '[)')
          && daterange(NEW.starts_on, NEW.ends_on, '[)')
  ) THEN
    RAISE EXCEPTION
      'site_availability_blocks overlaps pending/confirmed booking'
      USING ERRCODE = 'U0003',
            HINT = 'Cancel or adjust overlapping bookings before blocking these nights.';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.site_availability_blocks_refuse_live_bookings()
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.site_availability_blocks_refuse_live_bookings()
  FROM anon;
REVOKE ALL ON FUNCTION public.site_availability_blocks_refuse_live_bookings()
  FROM authenticated;

COMMENT ON FUNCTION public.site_availability_blocks_refuse_live_bookings() IS
  'BEFORE INSERT/UPDATE on site_availability_blocks: refuse ranges that overlap '
  'pending/confirmed bookings (U0003 → DB_AVAILABILITY_BLOCK_HAS_BOOKINGS). '
  'Takes _campy_lock_site_availability (#86).';

DROP TRIGGER IF EXISTS trg_site_availability_blocks_refuse_live_bookings
  ON public.site_availability_blocks;
CREATE TRIGGER trg_site_availability_blocks_refuse_live_bookings
  BEFORE INSERT OR UPDATE OF site_id, starts_on, ends_on
  ON public.site_availability_blocks
  FOR EACH ROW
  EXECUTE FUNCTION public.site_availability_blocks_refuse_live_bookings();

-- ---------------------------------------------------------------------------
-- Live bookings must not land on blocked nights (D5 integrity)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bookings_refuse_blocked_dates()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_pending int;
  v_confirmed int;
BEGIN
  v_pending := public._campy_booking_status_id('pending');
  v_confirmed := public._campy_booking_status_id('confirmed');

  -- Only occupy dates when pending/confirmed (same as bookings_no_overlap).
  IF NEW.status_id IS DISTINCT FROM v_pending
     AND NEW.status_id IS DISTINCT FROM v_confirmed THEN
    RETURN NEW;
  END IF;

  PERFORM public._campy_lock_site_availability(NEW.site_id);

  IF public.site_dates_blocked(NEW.site_id, NEW.check_in, NEW.check_out) THEN
    RAISE EXCEPTION
      'bookings conflict with site_availability_blocks (site_dates_blocked)'
      USING ERRCODE = 'U0004',
            HINT = 'Choose dates that are not owner-blocked.';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.bookings_refuse_blocked_dates() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bookings_refuse_blocked_dates() FROM anon;
REVOKE ALL ON FUNCTION public.bookings_refuse_blocked_dates() FROM authenticated;

COMMENT ON FUNCTION public.bookings_refuse_blocked_dates() IS
  'BEFORE INSERT/UPDATE on bookings: pending/confirmed stays cannot overlap '
  'site_availability_blocks (U0004 → DB_DATES_UNAVAILABLE). Locks site first (#86). '
  'D5 still should call site_dates_blocked for a clear pre-check; this closes the race.';

DROP TRIGGER IF EXISTS trg_bookings_refuse_blocked_dates ON public.bookings;
CREATE TRIGGER trg_bookings_refuse_blocked_dates
  BEFORE INSERT OR UPDATE OF site_id, check_in, check_out, status_id
  ON public.bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.bookings_refuse_blocked_dates();

-- ---------------------------------------------------------------------------
-- site_dates_blocked: fail closed; service_role only
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.site_dates_blocked(
  p_site_id uuid,
  p_check_in date,
  p_check_out date
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_site_id IS NULL
     OR p_check_in IS NULL
     OR p_check_out IS NULL
     OR p_check_out <= p_check_in THEN
    -- Fail closed: invalid stay must not read as "available".
    RETURN true;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.site_availability_blocks AS b
    WHERE b.site_id = p_site_id
      AND daterange(b.starts_on, b.ends_on, '[)')
          && daterange(p_check_in, p_check_out, '[)')
  );
END;
$$;

REVOKE ALL ON FUNCTION public.site_dates_blocked(uuid, date, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.site_dates_blocked(uuid, date, date) FROM anon;
REVOKE ALL ON FUNCTION public.site_dates_blocked(uuid, date, date)
  FROM authenticated;
GRANT EXECUTE ON FUNCTION public.site_dates_blocked(uuid, date, date)
  TO service_role;

COMMENT ON FUNCTION public.site_dates_blocked(uuid, date, date) IS
  'True when a block overlaps [p_check_in, p_check_out), OR when args are invalid '
  '(fail closed — #86). service_role / SECURITY DEFINER callers only (not granted to '
  'authenticated; avoids RLS bypass). D5: call inside definer RPC after '
  '_campy_lock_site_availability. D7: prefer set-based NOT EXISTS on '
  'site_availability_blocks inside the search RPC (inlinable GiST), not this helper '
  'per row.';

-- ---------------------------------------------------------------------------
-- Owner: SELECT only (Phase E adds writes + validation UI)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS site_availability_blocks_insert_park_owner
  ON public.site_availability_blocks;
DROP POLICY IF EXISTS site_availability_blocks_update_park_owner
  ON public.site_availability_blocks;
DROP POLICY IF EXISTS site_availability_blocks_delete_park_owner
  ON public.site_availability_blocks;

-- Re-assert grants: authenticated keeps INSERT/UPDATE/DELETE for platform_admin
-- policies; owners no longer match write policies.
REVOKE ALL ON TABLE public.site_availability_blocks FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.site_availability_blocks
  TO authenticated;

COMMENT ON TABLE public.site_availability_blocks IS
  'Owner/admin blocked date ranges per site (D4/#86). Half-open [starts_on, ends_on). '
  'RLS: platform_admin CRUD; park owner SELECT only until Phase E; anon/guest none. '
  'Mutually exclusive with pending/confirmed bookings (triggers + site lock).';

COMMIT;

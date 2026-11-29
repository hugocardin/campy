-- #82: pending booking hold TTL + sweeper + per-user open-pending cap.
-- Pending rows occupy bookings_no_overlap until cancelled; without expiry an
-- abandoned checkout holds the site forever. Create RPC should set
-- hold_expires_at explicitly; until then the BEFORE trigger stubs
-- now() + 30 minutes for pending inserts/updates.
--
-- Idempotent. Live schema_migrations version: 20261129005356.

BEGIN;

-- ---------------------------------------------------------------------------
-- Column + guest SELECT grant (keep in sync with data/bookings/guest-columns.ts)
-- ---------------------------------------------------------------------------
ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS hold_expires_at timestamptz;

COMMENT ON COLUMN public.bookings.hold_expires_at IS
  'Pending hold expiry (#82). Set by create RPC (or stubbed by trigger to '
  'now()+30min while RPC is absent). NULL for non-pending. Sweeper cancels '
  'when hold_expires_at <= now().';

-- Re-assert column-level SELECT so new column is visible to guests.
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
  hold_expires_at,
  created_at,
  updated_at
) ON TABLE public.bookings TO authenticated;

-- Partial index for sweeper (pending + expiry only).
CREATE INDEX IF NOT EXISTS bookings_pending_hold_expires_at_idx
  ON public.bookings (hold_expires_at)
  WHERE hold_expires_at IS NOT NULL;

COMMENT ON INDEX public.bookings_pending_hold_expires_at_idx IS
  'Sweeper lookup for expired pending holds (#82).';

-- ---------------------------------------------------------------------------
-- Helpers: status ids (seed names) + caps
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._campy_booking_status_id(p_name text)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT bs.id
  FROM public.booking_statuses AS bs
  WHERE bs.name = p_name;
$$;

REVOKE ALL ON FUNCTION public._campy_booking_status_id(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_booking_status_id(text) FROM anon;
REVOKE ALL ON FUNCTION public._campy_booking_status_id(text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public._campy_booking_status_id(text) TO service_role;

COMMENT ON FUNCTION public._campy_booking_status_id(text) IS
  'Lookup booking_statuses.id by name for triggers/RPCs (#82). service_role / '
  'SECURITY DEFINER callers only.';

-- ---------------------------------------------------------------------------
-- Stub TTL + open-pending cap (BEFORE INSERT OR UPDATE)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bookings_pending_hold_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_pending integer;
  v_cancelled integer;
  v_open integer;
  -- Keep in sync with lib/bookings/hold.ts
  v_ttl interval := interval '30 minutes';
  v_max_open integer := 3;
BEGIN
  SELECT public._campy_booking_status_id('pending') INTO v_pending;
  SELECT public._campy_booking_status_id('cancelled') INTO v_cancelled;

  IF v_pending IS NULL OR v_cancelled IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing pending/cancelled'
      USING ERRCODE = 'P0001';
  END IF;

  -- Leaving pending: clear hold expiry.
  IF NEW.status_id IS DISTINCT FROM v_pending THEN
    NEW.hold_expires_at := NULL;
    RETURN NEW;
  END IF;

  -- Pending: stub expiry when create RPC omitted it.
  IF NEW.hold_expires_at IS NULL THEN
    NEW.hold_expires_at := clock_timestamp() + v_ttl;
  END IF;

  -- Cap open pending holds per user (exclude this row on UPDATE).
  SELECT COUNT(*)::integer
  INTO v_open
  FROM public.bookings AS b
  WHERE b.user_id = NEW.user_id
    AND b.status_id = v_pending
    AND (TG_OP = 'INSERT' OR b.id IS DISTINCT FROM NEW.id);

  IF v_open >= v_max_open THEN
    -- U0002 = Campy: too many open pending holds (mapped in app).
    RAISE EXCEPTION 'Too many open pending booking holds'
      USING ERRCODE = 'U0002',
            DETAIL = format('max_open_pending=%s', v_max_open);
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.bookings_pending_hold_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bookings_pending_hold_guard() FROM anon;
REVOKE ALL ON FUNCTION public.bookings_pending_hold_guard() FROM authenticated;

COMMENT ON FUNCTION public.bookings_pending_hold_guard() IS
  'BEFORE INSERT/UPDATE on bookings: stub hold_expires_at for pending '
  '(30min) and cap open pending per user at 3 (#82). Non-pending clears '
  'hold_expires_at. Cap exceed → U0002 (app: DB_TOO_MANY_PENDING_HOLDS).';

DROP TRIGGER IF EXISTS trg_bookings_pending_hold_guard ON public.bookings;
CREATE TRIGGER trg_bookings_pending_hold_guard
  BEFORE INSERT OR UPDATE OF status_id, hold_expires_at, user_id
  ON public.bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.bookings_pending_hold_guard();

-- ---------------------------------------------------------------------------
-- Sweeper RPC (service_role / cron)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_expired_booking_holds(
  p_limit integer DEFAULT 500
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_pending integer;
  v_cancelled integer;
  v_limit integer;
  v_cancelled_count integer;
BEGIN
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 500), 1), 5000);

  SELECT public._campy_booking_status_id('pending') INTO v_pending;
  SELECT public._campy_booking_status_id('cancelled') INTO v_cancelled;

  IF v_pending IS NULL OR v_cancelled IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing pending/cancelled'
      USING ERRCODE = 'P0001';
  END IF;

  WITH doomed AS (
    SELECT b.id
    FROM public.bookings AS b
    WHERE b.status_id = v_pending
      AND b.hold_expires_at IS NOT NULL
      AND b.hold_expires_at <= clock_timestamp()
    ORDER BY b.hold_expires_at ASC, b.id ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  ),
  updated AS (
    UPDATE public.bookings AS b
    SET
      status_id = v_cancelled,
      hold_expires_at = NULL,
      updated_at = clock_timestamp()
    FROM doomed AS d
    WHERE b.id = d.id
    RETURNING b.id
  )
  SELECT COUNT(*)::integer INTO v_cancelled_count FROM updated;

  RETURN v_cancelled_count;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_expired_booking_holds(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cancel_expired_booking_holds(integer) FROM anon;
REVOKE ALL ON FUNCTION public.cancel_expired_booking_holds(integer) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_expired_booking_holds(integer) TO service_role;

COMMENT ON FUNCTION public.cancel_expired_booking_holds(integer) IS
  'Cancel up to p_limit (1..5000, default 500) expired pending holds '
  '(hold_expires_at <= now()). service_role / cron only (#82). '
  'SKIP LOCKED so concurrent sweeps do not block.';

COMMENT ON TABLE public.bookings IS
  'Guest reservations. RLS (#55): own-row / park-owner / platform_admin '
  'SELECT; anon revoked; no client write grants (Phase D RPC). Overlap '
  'EXCLUDE pending/confirmed (#80). Pending hold TTL + sweeper (#82). '
  'FK user_id → profiles ON DELETE RESTRICT — anonymize, do not hard-delete.';

COMMENT ON TABLE public.booking_statuses IS
  'Lookup: pending | confirmed | cancelled | refunded. '
  'bookings_no_overlap EXCLUDE (#80) bakes pending+confirmed ids at migration '
  'time — rebuild that constraint when adding statuses that should block dates. '
  'Pending holds expire via hold_expires_at + cancel_expired_booking_holds (#82).';

COMMIT;

-- #82 / PR #83 review: harden pending-hold guard + trigger order + INVOKER helper.
-- Idempotent. Live schema_migrations version: 20261129010236.

BEGIN;

-- ---------------------------------------------------------------------------
-- Status lookup: no need for DEFINER (callers are already DEFINER).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._campy_booking_status_id(p_name text)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY INVOKER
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
  'Lookup booking_statuses.id by name (#82). SECURITY INVOKER; EXECUTE service_role '
  'only. Called from DEFINER triggers/RPCs.';

-- ---------------------------------------------------------------------------
-- Pending hold guard: advisory lock, no forever-extend, clamp, expiry-aware cap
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
  v_max_hold interval := interval '2 hours';
  -- Keep in sync with probe docs (SQL is source of truth for TTL/cap).
  v_ttl interval := interval '30 minutes';
  v_max_open integer := 3;
  v_entering_pending boolean;
  v_base timestamptz;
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

  -- Serialize per-user pending creates/updates (cap race under READ COMMITTED).
  PERFORM pg_advisory_xact_lock(
    hashtextextended('bookings_pending_cap:' || NEW.user_id::text, 0)
  );

  -- Release this user's already-expired holds before counting / inserting.
  UPDATE public.bookings AS b
  SET
    status_id = v_cancelled,
    hold_expires_at = NULL,
    updated_at = clock_timestamp()
  WHERE b.user_id = NEW.user_id
    AND b.status_id = v_pending
    AND b.hold_expires_at IS NOT NULL
    AND b.hold_expires_at <= clock_timestamp()
    AND (TG_OP = 'INSERT' OR b.id IS DISTINCT FROM NEW.id);

  v_entering_pending :=
    TG_OP = 'INSERT'
    OR OLD.status_id IS DISTINCT FROM v_pending;

  IF NEW.hold_expires_at IS NULL THEN
    IF v_entering_pending THEN
      NEW.hold_expires_at := clock_timestamp() + v_ttl;
    ELSIF TG_OP = 'UPDATE' THEN
      -- Staying pending: do not re-stub on NULL (would extend forever).
      NEW.hold_expires_at := OLD.hold_expires_at;
      IF NEW.hold_expires_at IS NULL THEN
        NEW.hold_expires_at := clock_timestamp() + v_ttl;
      END IF;
    END IF;
  END IF;

  -- Clamp: never allow an unbounded / multi-day pending hold.
  v_base := COALESCE(NEW.created_at, clock_timestamp());
  IF NEW.hold_expires_at > v_base + v_max_hold THEN
    NEW.hold_expires_at := v_base + v_max_hold;
  END IF;
  IF NEW.hold_expires_at <= clock_timestamp() THEN
    NEW.hold_expires_at := clock_timestamp() + v_ttl;
    IF NEW.hold_expires_at > v_base + v_max_hold THEN
      NEW.hold_expires_at := v_base + v_max_hold;
    END IF;
  END IF;

  SELECT COUNT(*)::integer
  INTO v_open
  FROM public.bookings AS b
  WHERE b.user_id = NEW.user_id
    AND b.status_id = v_pending
    AND (b.hold_expires_at IS NULL OR b.hold_expires_at > clock_timestamp())
    AND (TG_OP = 'INSERT' OR b.id IS DISTINCT FROM NEW.id);

  IF v_open >= v_max_open THEN
    RAISE EXCEPTION 'Too many open pending booking holds'
      USING ERRCODE = 'U0002',
            DETAIL = format('max_open_pending=%s', v_max_open);
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.bookings_pending_hold_guard() IS
  'BEFORE INSERT/UPDATE: stub/clamp pending hold_expires_at (TTL 30m, max 2h), '
  'cancel caller expired holds, advisory-lock + cap open pending at 3 (#82/#83). '
  'U0002 → DB_TOO_MANY_PENDING_HOLDS. Does not re-stub NULL on stay-pending UPDATE.';

-- Trigger order: live-guest (U0001) before hold guard (U0002).
DROP TRIGGER IF EXISTS trg_bookings_require_live_guest ON public.bookings;
DROP TRIGGER IF EXISTS trg_bookings_pending_hold_guard ON public.bookings;
DROP TRIGGER IF EXISTS trg_bookings_10_require_live_guest ON public.bookings;
DROP TRIGGER IF EXISTS trg_bookings_20_pending_hold_guard ON public.bookings;

CREATE TRIGGER trg_bookings_10_require_live_guest
  BEFORE INSERT OR UPDATE OF user_id ON public.bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.bookings_require_live_guest();

CREATE TRIGGER trg_bookings_20_pending_hold_guard
  BEFORE INSERT OR UPDATE OF status_id, hold_expires_at, user_id
  ON public.bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.bookings_pending_hold_guard();

-- Backfill any pending rows that still lack expiry (disable guard to avoid
-- U0002 mid-migration if a user already has >3 pending).
ALTER TABLE public.bookings DISABLE TRIGGER trg_bookings_20_pending_hold_guard;

UPDATE public.bookings AS b
SET
  hold_expires_at = clock_timestamp() + interval '30 minutes',
  updated_at = clock_timestamp()
FROM public.booking_statuses AS s
WHERE s.id = b.status_id
  AND s.name = 'pending'
  AND b.hold_expires_at IS NULL;

ALTER TABLE public.bookings ENABLE TRIGGER trg_bookings_20_pending_hold_guard;

-- Anonymize: release open pending holds so they stop blocking sites.
CREATE OR REPLACE FUNCTION public.anonymize_profile_for_deletion(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_guest_role_id integer;
  v_anon_email text;
  v_pending integer;
  v_cancelled integer;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required'
      USING ERRCODE = '22023';
  END IF;

  IF NOT public._campy_is_trusted_profile_writer() THEN
    RAISE EXCEPTION 'anonymize_profile_for_deletion requires service_role'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('campy_platform_admin_roles'));

  IF EXISTS (
    SELECT 1
    FROM public.profiles AS p
    INNER JOIN public.user_roles AS r ON r.id = p.role_id
    WHERE p.id = p_user_id
      AND r.code = 'platform_admin'
      AND p.deleted_at IS NULL
  ) AND NOT EXISTS (
    SELECT 1
    FROM public.profiles AS p
    INNER JOIN public.user_roles AS r ON r.id = p.role_id
    WHERE p.id IS DISTINCT FROM p_user_id
      AND r.code = 'platform_admin'
      AND p.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'cannot anonymize the last platform_admin'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT r.id
  INTO STRICT v_guest_role_id
  FROM public.user_roles AS r
  WHERE r.code = 'user';

  v_anon_email := public._campy_anonymized_email(p_user_id);

  UPDATE public.profiles AS p
  SET
    full_name = NULL,
    email = v_anon_email,
    default_rig_length = NULL,
    preferred_rig_unit = NULL,
    preferred_site_type_id = NULL,
    notification_preferences = NULL,
    bookmarked_campgrounds = NULL,
    role_id = v_guest_role_id,
    deleted_at = COALESCE(p.deleted_at, now()),
    updated_at = now()
  WHERE p.id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'profile not found'
      USING ERRCODE = 'P0002';
  END IF;

  -- Free dates held by abandoned checkouts (#82/#83 review).
  SELECT public._campy_booking_status_id('pending') INTO v_pending;
  SELECT public._campy_booking_status_id('cancelled') INTO v_cancelled;
  IF v_pending IS NOT NULL AND v_cancelled IS NOT NULL THEN
    UPDATE public.bookings AS b
    SET
      status_id = v_cancelled,
      hold_expires_at = NULL,
      updated_at = clock_timestamp()
    WHERE b.user_id = p_user_id
      AND b.status_id = v_pending;
  END IF;
END;
$$;

COMMENT ON FUNCTION public.anonymize_profile_for_deletion(uuid) IS
  'Soft-delete + strip profile PII; demote to user; cancel open pending bookings '
  '(#80/#82). service_role only. Keep Auth ban/scrub in the same server path.';

COMMIT;

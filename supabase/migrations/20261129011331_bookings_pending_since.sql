-- #82 / PR #83: pending_since for hold lifetime + cron.job_run_details purge.
-- Stay-pending clamps must use when the row entered pending, not created_at.
-- Idempotent.

BEGIN;

-- ---------------------------------------------------------------------------
-- pending_since: window start for hold_expires_at clamp
-- ---------------------------------------------------------------------------
ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS pending_since timestamptz;

COMMENT ON COLUMN public.bookings.pending_since IS
  'When this row last entered pending (#82/#83). Set by bookings_pending_hold_guard '
  'on INSERT / status → pending; cleared when leaving pending. Stay-pending clamp '
  'uses pending_since + 2h (not created_at) so re-opened holds keep a full window.';

-- Guest SELECT grant (keep in sync with data/bookings/guest-columns.ts)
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
  pending_since,
  created_at,
  updated_at
) ON TABLE public.bookings TO authenticated;

-- Existing open pending: treat created_at as pending entry.
UPDATE public.bookings AS b
SET pending_since = COALESCE(b.pending_since, b.created_at)
WHERE b.status_id = public._campy_booking_status_id('pending')
  AND b.pending_since IS NULL;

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
  v_ttl interval := interval '30 minutes';
  v_max_open integer := 3;
  v_entering_pending boolean;
  v_cap timestamptz;
BEGIN
  SELECT public._campy_booking_status_id('pending') INTO v_pending;
  SELECT public._campy_booking_status_id('cancelled') INTO v_cancelled;

  IF v_pending IS NULL OR v_cancelled IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing pending/cancelled'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.status_id IS DISTINCT FROM v_pending THEN
    NEW.hold_expires_at := NULL;
    NEW.pending_since := NULL;
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('bookings_pending_cap:' || NEW.user_id::text, 0)
  );

  v_entering_pending :=
    TG_OP = 'INSERT'
    OR OLD.status_id IS DISTINCT FROM v_pending;

  -- Inline release only on INSERT (create path). Stay-pending / multi-row UPDATE
  -- must not cancel sibling targets of the same statement (tuple-already-modified).
  -- Phase D create RPC should also release overlapping expired holds for the site.
  IF TG_OP = 'INSERT' THEN
    UPDATE public.bookings AS b
    SET
      status_id = v_cancelled,
      hold_expires_at = NULL,
      pending_since = NULL,
      updated_at = clock_timestamp()
    WHERE b.user_id = NEW.user_id
      AND b.status_id = v_pending
      AND b.hold_expires_at IS NOT NULL
      AND b.hold_expires_at <= clock_timestamp()
      AND b.id IS DISTINCT FROM NEW.id;
  END IF;

  IF v_entering_pending THEN
    NEW.pending_since := clock_timestamp();
  ELSE
    -- Callers cannot move the window start.
    NEW.pending_since := COALESCE(
      OLD.pending_since,
      NEW.created_at,
      clock_timestamp()
    );
  END IF;

  v_cap := NEW.pending_since + v_max_hold;

  IF NEW.hold_expires_at IS NULL THEN
    IF v_entering_pending THEN
      NEW.hold_expires_at := LEAST(clock_timestamp() + v_ttl, v_cap);
    ELSIF TG_OP = 'UPDATE' THEN
      -- Preserve prior expiry (may already be past — sweeper / create RPC clear it).
      NEW.hold_expires_at := OLD.hold_expires_at;
    END IF;
  ELSIF NEW.hold_expires_at > v_cap THEN
    NEW.hold_expires_at := v_cap;
  END IF;

  -- Entering pending with a past client-supplied expiry → stub fresh TTL.
  -- Stay-pending: leave an already-expired hold alone (do not revive).
  IF v_entering_pending
     AND NEW.hold_expires_at IS NOT NULL
     AND NEW.hold_expires_at <= clock_timestamp() THEN
    NEW.hold_expires_at := LEAST(clock_timestamp() + v_ttl, v_cap);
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
  'BEFORE INSERT/UPDATE: stub/clamp pending hold_expires_at (TTL 30m, cap '
  'pending_since+2h), set/clear pending_since, INSERT-only cancel of caller expired '
  'holds, advisory-lock + cap open pending at 3 (#82/#83). Stay-pending UPDATE does '
  'not re-stub NULL or revive expired holds; callers cannot move pending_since.';

-- Fire when pending_since is written too (lock window start).
DROP TRIGGER IF EXISTS trg_bookings_20_pending_hold_guard ON public.bookings;
CREATE TRIGGER trg_bookings_20_pending_hold_guard
  BEFORE INSERT OR UPDATE OF status_id, hold_expires_at, pending_since, user_id
  ON public.bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.bookings_pending_hold_guard();

-- Sweeper: clear pending_since with hold_expires_at
CREATE OR REPLACE FUNCTION public.cancel_expired_booking_holds(p_limit integer DEFAULT 500)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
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
      pending_since = NULL,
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
  '(hold_expires_at <= now()). Clears pending_since. service_role / cron only (#82). '
  'SKIP LOCKED so concurrent sweeps do not block.';

-- Anonymize: also clear pending_since on cancelled pending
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

  -- Whole delete-account flow (Auth ban + scrub) must be one server path.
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

  -- Trusted-writer path covers email; no GUC needed.
  -- Keep in sync with grant_profiles_authenticated_update_allowlist editable cols
  -- (+ email). New PII columns on profiles must be NULLed here.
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
      pending_since = NULL,
      updated_at = clock_timestamp()
    WHERE b.user_id = p_user_id
      AND b.status_id = v_pending;
  END IF;
END;
$$;

COMMENT ON FUNCTION public.anonymize_profile_for_deletion(uuid) IS
  'Soft-delete + strip PII + demote to user role; cancel open pending bookings '
  '(#80/#82). service_role only. Keep Auth ban/scrub in the same server action. '
  'New profiles PII columns must be cleared here. Last-admin guard excludes '
  'soft-deleted profiles.';

-- ---------------------------------------------------------------------------
-- Prune pg_cron run history (grows unbounded otherwise)
-- ---------------------------------------------------------------------------
DO $cron$
BEGIN
  PERFORM cron.unschedule(j.jobid)
  FROM cron.job AS j
  WHERE j.jobname = 'purge-cron-job-run-details';
EXCEPTION
  WHEN undefined_table THEN
    NULL;
  WHEN undefined_function THEN
    NULL;
END
$cron$;

SELECT cron.schedule(
  'purge-cron-job-run-details',
  '17 3 * * *',
  $$DELETE FROM cron.job_run_details WHERE end_time < now() - interval '7 days'$$
);

COMMIT;

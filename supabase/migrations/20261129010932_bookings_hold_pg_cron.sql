-- #82 / PR #83: pg_cron primary sweeper + hold-guard / anonymize review follow-ups.
-- Vercel daily cron remains a Hobby-safe HTTP backup.
-- Idempotent.

BEGIN;

-- ---------------------------------------------------------------------------
-- Hold guard: INSERT-only inline cancel; fresh window on re-enter pending;
-- do not revive expired holds on stay-pending UPDATE (#83 review).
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
      updated_at = clock_timestamp()
    WHERE b.user_id = NEW.user_id
      AND b.status_id = v_pending
      AND b.hold_expires_at IS NOT NULL
      AND b.hold_expires_at <= clock_timestamp()
      AND b.id IS DISTINCT FROM NEW.id;
  END IF;

  -- Fresh lifetime when entering pending (INSERT or status → pending).
  -- Stay-pending keeps created_at-based cap so holds cannot drift forever.
  IF v_entering_pending THEN
    v_cap := clock_timestamp() + v_max_hold;
  ELSE
    v_cap := LEAST(
      COALESCE(NEW.created_at, clock_timestamp()) + v_max_hold,
      clock_timestamp() + v_max_hold
    );
  END IF;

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
  'BEFORE INSERT/UPDATE: stub/clamp pending hold_expires_at (TTL 30m, cap 2h from '
  'pending entry or created_at), INSERT-only cancel of caller expired holds, '
  'advisory-lock + cap open pending at 3 (#82/#83). Stay-pending UPDATE does not '
  're-stub NULL or revive expired holds.';

-- ---------------------------------------------------------------------------
-- Restore anonymize maintainer comments lost in 20261129010236 (#83 review)
-- ---------------------------------------------------------------------------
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
-- Primary TTL sweeper: pg_cron every 5 minutes
-- ---------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA extensions;

DO $cron$
BEGIN
  PERFORM cron.unschedule(j.jobid)
  FROM cron.job AS j
  WHERE j.jobname = 'cancel-expired-booking-holds';
EXCEPTION
  WHEN undefined_table THEN
    NULL;
  WHEN undefined_function THEN
    NULL;
END
$cron$;

SELECT cron.schedule(
  'cancel-expired-booking-holds',
  '*/5 * * * *',
  $$SELECT public.cancel_expired_booking_holds(500)$$
);

COMMIT;

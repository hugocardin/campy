-- D4/#86 follow-up: invalid booking ranges skip block check (let dates CHK raise);
-- document READ COMMITTED assumption on the site availability lock.
-- Idempotent. Apply after 20261129211745.

BEGIN;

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

  -- Let bookings_dates_chk / NOT NULL report invalid ranges — don't map them
  -- to U0004 / DB_DATES_UNAVAILABLE via fail-closed site_dates_blocked (#86).
  IF NEW.check_in IS NULL
     OR NEW.check_out IS NULL
     OR NEW.check_out <= NEW.check_in THEN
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

COMMENT ON FUNCTION public.bookings_refuse_blocked_dates() IS
  'BEFORE INSERT/UPDATE on bookings: pending/confirmed stays cannot overlap '
  'site_availability_blocks (U0004 → DB_DATES_UNAVAILABLE). Skips invalid date '
  'ranges so bookings_dates_chk can raise. Locks site first (#86). '
  'D5 still should call site_dates_blocked for a clear pre-check; this closes the race '
  'under READ COMMITTED (Supabase default — do not raise isolation in the RPC).';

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
  PERFORM pg_advisory_xact_lock(
    hashtext('campy_site_avail'),
    hashtext(p_site_id::text)
  );
END;
$$;

COMMENT ON FUNCTION public._campy_lock_site_availability(uuid) IS
  'Transaction-scoped advisory lock for site availability vs bookings (#86). '
  'Closes the check-then-insert race under READ COMMITTED (Supabase default): '
  'the next statement takes a fresh snapshot after the lock. Do not run D5 at '
  'REPEATABLE READ / SERIALIZABLE without a different serialization strategy. '
  'Triggers call it; D5 create RPC should call it before check+INSERT. '
  'service_role / DEFINER callers only.';

COMMIT;

-- #196 slice 2: owner notification stamps and digest send table are
-- service-role only. Authenticated clients cannot read them.
-- Needs 20261224010000_park_ops_booking_notifications.sql.
-- Do not run against the shared/live Supabase project.

BEGIN;

DO $smoke$
DECLARE
  v_has_sent boolean;
  v_has_claimed boolean;
  v_table boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'bookings'
      AND column_name = 'owner_notification_sent_at'
  ) INTO v_has_sent;
  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'bookings'
      AND column_name = 'owner_notification_claimed_at'
  ) INTO v_has_claimed;
  SELECT EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'park_arrivals_digest_sends'
  ) INTO v_table;

  IF NOT v_has_sent OR NOT v_has_claimed OR NOT v_table THEN
    RAISE EXCEPTION 'park-ops notification schema missing';
  END IF;

  IF has_column_privilege(
    'authenticated',
    'public.bookings',
    'owner_notification_sent_at',
    'SELECT'
  ) THEN
    RAISE EXCEPTION 'authenticated must not SELECT owner_notification_sent_at';
  END IF;

  IF has_table_privilege(
    'authenticated',
    'public.park_arrivals_digest_sends',
    'SELECT'
  ) THEN
    RAISE EXCEPTION 'authenticated must not SELECT park_arrivals_digest_sends';
  END IF;

  RAISE NOTICE 'ok park-ops notification privileges';
END
$smoke$;

ROLLBACK;

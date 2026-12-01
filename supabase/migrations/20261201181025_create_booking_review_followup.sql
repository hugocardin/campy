-- D5 / PR #87 follow-up: simulate outcome column, cancel_pending_booking_hold.
-- Idempotent.

BEGIN;

-- ---------------------------------------------------------------------------
-- simulate_booking_payment: explicit outcome (confirmed|payment_failed|hold_expired)
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.simulate_booking_payment(uuid, boolean);

CREATE FUNCTION public.simulate_booking_payment(
  p_booking_id uuid,
  p_success boolean
)
RETURNS TABLE (
  id uuid,
  user_id uuid,
  site_id uuid,
  check_in date,
  check_out date,
  nights integer,
  total_price numeric,
  status_id integer,
  status_name text,
  hold_expires_at timestamptz,
  pending_since timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  outcome text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_pending integer;
  v_confirmed integer;
  v_cancelled integer;
  v_row public.bookings%ROWTYPE;
  v_status_name text;
  v_outcome text;
BEGIN
  IF NOT public._campy_is_trusted_profile_writer() THEN
    RAISE EXCEPTION 'simulate_booking_payment: service_role only'
      USING ERRCODE = '42501';
  END IF;

  IF p_booking_id IS NULL OR p_success IS NULL THEN
    RAISE EXCEPTION 'simulate_booking_payment: booking id and success required'
      USING ERRCODE = '22023',
            DETAIL = 'invalid_args';
  END IF;

  v_pending := public._campy_booking_status_id('pending');
  v_confirmed := public._campy_booking_status_id('confirmed');
  v_cancelled := public._campy_booking_status_id('cancelled');
  IF v_pending IS NULL OR v_confirmed IS NULL OR v_cancelled IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing pending/confirmed/cancelled'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT b.*
  INTO v_row
  FROM public.bookings AS b
  WHERE b.id = p_booking_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'simulate_booking_payment: booking not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF NOT public._campy_profile_is_live(v_row.user_id) THEN
    RAISE EXCEPTION 'simulate_booking_payment: guest profile soft-deleted'
      USING ERRCODE = 'U0001';
  END IF;

  IF v_row.status_id IS DISTINCT FROM v_pending THEN
    RAISE EXCEPTION 'simulate_booking_payment: booking not pending'
      USING ERRCODE = '22023',
            DETAIL = 'not_pending';
  END IF;

  IF v_row.hold_expires_at IS NOT NULL
     AND v_row.hold_expires_at <= clock_timestamp() THEN
    UPDATE public.bookings AS b
    SET
      status_id = v_cancelled,
      hold_expires_at = NULL,
      updated_at = clock_timestamp()
    WHERE b.id = v_row.id
    RETURNING b.* INTO v_row;

    RETURN QUERY
    SELECT
      v_row.id,
      v_row.user_id,
      v_row.site_id,
      v_row.check_in,
      v_row.check_out,
      v_row.nights,
      v_row.total_price,
      v_row.status_id,
      'cancelled'::text,
      v_row.hold_expires_at,
      v_row.pending_since,
      v_row.created_at,
      v_row.updated_at,
      'hold_expired'::text;
    RETURN;
  END IF;

  IF p_success THEN
    UPDATE public.bookings AS b
    SET
      status_id = v_confirmed,
      hold_expires_at = NULL,
      updated_at = clock_timestamp()
    WHERE b.id = v_row.id
    RETURNING b.* INTO v_row;
    v_status_name := 'confirmed';
    v_outcome := 'confirmed';
  ELSE
    UPDATE public.bookings AS b
    SET
      status_id = v_cancelled,
      hold_expires_at = NULL,
      updated_at = clock_timestamp()
    WHERE b.id = v_row.id
    RETURNING b.* INTO v_row;
    v_status_name := 'cancelled';
    v_outcome := 'payment_failed';
  END IF;

  RETURN QUERY
  SELECT
    v_row.id,
    v_row.user_id,
    v_row.site_id,
    v_row.check_in,
    v_row.check_out,
    v_row.nights,
    v_row.total_price,
    v_row.status_id,
    v_status_name,
    v_row.hold_expires_at,
    v_row.pending_since,
    v_row.created_at,
    v_row.updated_at,
    v_outcome;
END;
$$;

REVOKE ALL ON FUNCTION public.simulate_booking_payment(uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.simulate_booking_payment(uuid, boolean) FROM anon;
REVOKE ALL ON FUNCTION public.simulate_booking_payment(uuid, boolean)
  FROM authenticated;
GRANT EXECUTE ON FUNCTION public.simulate_booking_payment(uuid, boolean)
  TO service_role;

COMMENT ON FUNCTION public.simulate_booking_payment(uuid, boolean) IS
  'D5 Phase F Stripe stub — service_role only. Returns outcome '
  'confirmed|payment_failed|hold_expired. Requires CAMPY_SIMULATED_PAYMENTS=1 '
  'in the app. Remove in Phase F.';

-- ---------------------------------------------------------------------------
-- cancel_pending_booking_hold: guest releases own live pending hold
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_pending_booking_hold(p_booking_id uuid)
RETURNS TABLE (
  id uuid,
  user_id uuid,
  site_id uuid,
  check_in date,
  check_out date,
  nights integer,
  total_price numeric,
  status_id integer,
  status_name text,
  hold_expires_at timestamptz,
  pending_since timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  outcome text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_jwt uuid;
  v_pending integer;
  v_cancelled integer;
  v_row public.bookings%ROWTYPE;
BEGIN
  IF NOT public._campy_write_caller_allowed() THEN
    RAISE EXCEPTION 'cancel_pending_booking_hold: caller not allowed'
      USING ERRCODE = '42501';
  END IF;

  IF p_booking_id IS NULL THEN
    RAISE EXCEPTION 'cancel_pending_booking_hold: booking id required'
      USING ERRCODE = '22023',
            DETAIL = 'invalid_args';
  END IF;

  v_jwt := (SELECT auth.uid());
  IF v_jwt IS NULL AND NOT public._campy_is_trusted_profile_writer() THEN
    RAISE EXCEPTION 'cancel_pending_booking_hold: auth required'
      USING ERRCODE = '42501';
  END IF;

  v_pending := public._campy_booking_status_id('pending');
  v_cancelled := public._campy_booking_status_id('cancelled');
  IF v_pending IS NULL OR v_cancelled IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing pending/cancelled'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT b.*
  INTO v_row
  FROM public.bookings AS b
  WHERE b.id = p_booking_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'cancel_pending_booking_hold: booking not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_jwt IS NOT NULL AND v_row.user_id IS DISTINCT FROM v_jwt THEN
    RAISE EXCEPTION 'cancel_pending_booking_hold: not booking owner'
      USING ERRCODE = '42501';
  END IF;

  IF NOT public._campy_profile_is_live(v_row.user_id) THEN
    RAISE EXCEPTION 'cancel_pending_booking_hold: guest profile soft-deleted'
      USING ERRCODE = 'U0001';
  END IF;

  IF v_row.status_id IS DISTINCT FROM v_pending THEN
    RAISE EXCEPTION 'cancel_pending_booking_hold: booking not pending'
      USING ERRCODE = '22023',
            DETAIL = 'not_pending';
  END IF;

  UPDATE public.bookings AS b
  SET
    status_id = v_cancelled,
    hold_expires_at = NULL,
    updated_at = clock_timestamp()
  WHERE b.id = v_row.id
  RETURNING b.* INTO v_row;

  RETURN QUERY
  SELECT
    v_row.id,
    v_row.user_id,
    v_row.site_id,
    v_row.check_in,
    v_row.check_out,
    v_row.nights,
    v_row.total_price,
    v_row.status_id,
    'cancelled'::text,
    v_row.hold_expires_at,
    v_row.pending_since,
    v_row.created_at,
    v_row.updated_at,
    'cancelled_by_guest'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_pending_booking_hold(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cancel_pending_booking_hold(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.cancel_pending_booking_hold(uuid)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_pending_booking_hold(uuid)
  TO service_role;

COMMENT ON FUNCTION public.cancel_pending_booking_hold(uuid) IS
  'D5: guest releases own pending hold (Change dates). JWT owner or service_role. '
  'outcome cancelled_by_guest.';

COMMIT;

-- D5 / PR #87 review: lock down simulate_booking_payment, fix expired-hold
-- cancel+raise rollback, DETAIL markers, Americas check-in floor, commission clamp.
-- Idempotent CREATE OR REPLACE + REVOKE/GRANT.

BEGIN;

-- ---------------------------------------------------------------------------
-- create_booking: DETAIL markers, UTC-1 check-in floor, commission clamp
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_booking(
  p_site_id uuid,
  p_check_in date,
  p_check_out date,
  p_user_id uuid DEFAULT NULL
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
  updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_jwt uuid;
  v_user uuid;
  v_pending integer;
  v_cancelled integer;
  v_price_per_night numeric(10, 2);
  v_min_stay integer;
  v_nights integer;
  v_total numeric(10, 2);
  v_commission numeric(8, 2);
  v_commission_type text;
  v_commission_value numeric(8, 2);
  v_campground_active boolean;
  v_row public.bookings%ROWTYPE;
  v_earliest date;
BEGIN
  IF NOT public._campy_write_caller_allowed() THEN
    RAISE EXCEPTION 'create_booking: caller not allowed'
      USING ERRCODE = '42501';
  END IF;

  v_jwt := (SELECT auth.uid());
  IF v_jwt IS NOT NULL THEN
    IF p_user_id IS NOT NULL AND p_user_id IS DISTINCT FROM v_jwt THEN
      RAISE EXCEPTION 'create_booking: p_user_id must match auth.uid()'
        USING ERRCODE = '42501';
    END IF;
    v_user := v_jwt;
  ELSE
    IF p_user_id IS NULL THEN
      RAISE EXCEPTION 'create_booking: p_user_id required for trusted writers'
        USING ERRCODE = '22023',
              DETAIL = 'missing_user';
    END IF;
    v_user := p_user_id;
  END IF;

  IF NOT public._campy_profile_is_live(v_user) THEN
    RAISE EXCEPTION 'create_booking: guest profile soft-deleted'
      USING ERRCODE = 'U0001';
  END IF;

  IF p_site_id IS NULL
     OR p_check_in IS NULL
     OR p_check_out IS NULL
     OR p_check_out <= p_check_in THEN
    RAISE EXCEPTION 'create_booking: invalid site or dates'
      USING ERRCODE = '22023',
            DETAIL = 'invalid_dates';
  END IF;

  -- Americas evening arrivals: allow UTC "yesterday" as earliest check-in
  -- until park-local TZ exists (PR #87 review).
  v_earliest := (timezone('utc', now()))::date - 1;
  IF p_check_in < v_earliest THEN
    RAISE EXCEPTION 'create_booking: check_in in the past'
      USING ERRCODE = '22023',
            DETAIL = 'in_past';
  END IF;

  v_nights := (p_check_out - p_check_in);
  IF v_nights < 1 THEN
    RAISE EXCEPTION 'create_booking: nights out of range'
      USING ERRCODE = '22023',
            DETAIL = 'range';
  END IF;
  IF v_nights > 90 THEN
    RAISE EXCEPTION 'create_booking: nights out of range'
      USING ERRCODE = '22023',
            DETAIL = 'too_long';
  END IF;

  PERFORM public._campy_lock_site_availability(p_site_id);

  v_pending := public._campy_booking_status_id('pending');
  v_cancelled := public._campy_booking_status_id('cancelled');
  IF v_pending IS NULL OR v_cancelled IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing pending/cancelled'
      USING ERRCODE = 'P0001';
  END IF;

  -- #84: free overlapping expired pending holds before INSERT.
  UPDATE public.bookings AS b
  SET
    status_id = v_cancelled,
    hold_expires_at = NULL,
    updated_at = clock_timestamp()
  WHERE b.site_id = p_site_id
    AND b.status_id = v_pending
    AND b.hold_expires_at IS NOT NULL
    AND b.hold_expires_at <= clock_timestamp()
    AND daterange(b.check_in, b.check_out, '[)')
        && daterange(p_check_in, p_check_out, '[)');

  IF public.site_dates_blocked(p_site_id, p_check_in, p_check_out) THEN
    RAISE EXCEPTION
      'create_booking: dates blocked (site_dates_blocked)'
      USING ERRCODE = 'U0004',
            HINT = 'Choose dates that are not owner-blocked.';
  END IF;

  SELECT
    s.price_per_night_base,
    s.min_stay_nights,
    c.active,
    ct.name,
    c.commission_value
  INTO
    v_price_per_night,
    v_min_stay,
    v_campground_active,
    v_commission_type,
    v_commission_value
  FROM public.sites AS s
  JOIN public.campgrounds AS c ON c.id = s.campground_id
  LEFT JOIN public.commission_types AS ct ON ct.id = c.commission_type_id
  WHERE s.id = p_site_id;

  IF NOT FOUND OR v_campground_active IS NOT TRUE THEN
    RAISE EXCEPTION 'create_booking: site not found or inactive park'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_price_per_night IS NULL OR v_price_per_night < 0 THEN
    RAISE EXCEPTION 'create_booking: site price missing'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_min_stay IS NULL OR v_nights < GREATEST(v_min_stay, 1) THEN
    RAISE EXCEPTION 'create_booking: below min stay'
      USING ERRCODE = '22023',
            DETAIL = 'below_min_stay';
  END IF;

  -- Base × nights only (D5). pricing_rules evaluation deferred — intentional.
  v_total := round(v_price_per_night * v_nights, 2);

  IF v_commission_type = 'percent' THEN
    v_commission := LEAST(
      round(v_total * COALESCE(v_commission_value, 0) / 100.0, 2),
      999999.99
    );
  ELSIF v_commission_type = 'fixed' THEN
    v_commission := LEAST(COALESCE(v_commission_value, 0), v_total, 999999.99);
  ELSE
    v_commission := 0;
  END IF;

  INSERT INTO public.bookings AS b (
    user_id,
    site_id,
    check_in,
    check_out,
    total_price,
    status_id,
    commission_amount
  )
  VALUES (
    v_user,
    p_site_id,
    p_check_in,
    p_check_out,
    v_total,
    v_pending,
    v_commission
  )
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
    'pending'::text,
    v_row.hold_expires_at,
    v_row.pending_since,
    v_row.created_at,
    v_row.updated_at;
END;
$$;

COMMENT ON FUNCTION public.create_booking(uuid, date, date, uuid) IS
  'D5: create a pending booking hold. SECURITY DEFINER; price/status server-owned. '
  'Gates soft-deleted callers via _campy_write_caller_allowed + _campy_profile_is_live. '
  'Locks site, releases overlapping expired holds (#84), refuses site_dates_blocked '
  '(U0004). Check-in floor = UTC today - 1 (Americas evening). 22023 DETAIL: '
  'in_past|too_long|below_min_stay|invalid_dates|range|missing_user. '
  'pricing_rules ignored until later (base × nights).';

-- ---------------------------------------------------------------------------
-- simulate_booking_payment: service_role only; expired → cancel+return (no RAISE)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.simulate_booking_payment(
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
  updated_at timestamptz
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
BEGIN
  -- Trusted writers only (service_role). EXECUTE also revoked from
  -- authenticated — app uses admin client after JWT ownership check.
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

  -- Expired hold: cancel and RETURN (do not RAISE — that would roll back the
  -- cancel). App maps success=true + cancelled → BOOKING_HOLD_EXPIRED.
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
      v_row.updated_at;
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
  ELSE
    UPDATE public.bookings AS b
    SET
      status_id = v_cancelled,
      hold_expires_at = NULL,
      updated_at = clock_timestamp()
    WHERE b.id = v_row.id
    RETURNING b.* INTO v_row;
    v_status_name := 'cancelled';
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
    v_row.updated_at;
END;
$$;

REVOKE ALL ON FUNCTION public.simulate_booking_payment(uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.simulate_booking_payment(uuid, boolean) FROM anon;
REVOKE ALL ON FUNCTION public.simulate_booking_payment(uuid, boolean)
  FROM authenticated;
GRANT EXECUTE ON FUNCTION public.simulate_booking_payment(uuid, boolean)
  TO service_role;

COMMENT ON FUNCTION public.simulate_booking_payment(uuid, boolean) IS
  'D5 Phase F Stripe stub — service_role EXECUTE only (not authenticated). '
  'App server action verifies JWT ownership then calls via admin client; '
  'requires CAMPY_SIMULATED_PAYMENTS=1. Expired holds cancel and RETURN '
  'cancelled (no RAISE). Remove in Phase F.';

COMMIT;

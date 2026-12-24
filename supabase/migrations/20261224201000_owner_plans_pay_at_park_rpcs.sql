-- Issue 231 RPCs: plan commission on create/move, pay-at-park confirm,
-- no-show / paid-at-park, and cancel refund flags. No Stripe.
-- Apply after 20261224200000_owner_plans_pay_at_park.sql.
-- Do not apply to shared/live Supabase from this PR.

BEGIN;

CREATE OR REPLACE FUNCTION public._campy_cancel_deposit_refundable(
  p_booking public.bookings,
  p_actor_role text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_country text;
  v_grace integer;
  v_days integer;
  v_tz text;
  v_today date;
  v_campground_id uuid;
BEGIN
  IF p_booking.payment_mode IS DISTINCT FROM 'pay_at_park' THEN
    RETURN false;
  END IF;
  IF coalesce(p_booking.deposit_amount, 0) <= 0 THEN
    RETURN false;
  END IF;
  -- Owner / park cancel or move-out is always refundable.
  IF p_actor_role IS DISTINCT FROM 'guest' THEN
    RETURN true;
  END IF;

  SELECT s.campground_id INTO v_campground_id
  FROM public.sites AS s
  WHERE s.id = p_booking.site_id;

  SELECT public.normalize_listing_country(c.country), c.timezone
    INTO v_country, v_tz
  FROM public.campgrounds AS c
  WHERE c.id = v_campground_id;

  SELECT r.grace_hours, r.min_days_before_stay
    INTO v_grace, v_days
  FROM public.deposit_refund_rules AS r
  WHERE r.country = coalesce(v_country, 'CA');

  IF v_grace IS NULL THEN
    RETURN false;
  END IF;

  IF p_booking.created_at IS NULL
     OR clock_timestamp() > p_booking.created_at + make_interval(hours => v_grace) THEN
    RETURN false;
  END IF;

  v_today := (timezone(coalesce(v_tz, 'America/Toronto'), clock_timestamp()))::date;
  IF p_booking.check_in <= (v_today + v_days) THEN
    RETURN false;
  END IF;
  RETURN true;
END;
$$;

COMMENT ON FUNCTION public._campy_cancel_deposit_refundable(public.bookings, text) IS
  'Pay-at-park deposit refund flag (#231). Park cancel is always refundable. '
  'Guest cancel is refundable only inside the country grace window and when check-in is more than min days away.';

REVOKE ALL ON FUNCTION public._campy_cancel_deposit_refundable(public.bookings, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public._campy_cancel_deposit_refundable(public.bookings, text) TO service_role;

DROP FUNCTION IF EXISTS public.create_booking(
  uuid, date, date, uuid, integer, integer, smallint[], integer
);

CREATE FUNCTION public.create_booking(
  p_site_id uuid,
  p_check_in date,
  p_check_out date,
  p_user_id uuid DEFAULT NULL::uuid,
  p_guests integer DEFAULT NULL,
  p_adults integer DEFAULT NULL,
  p_child_ages smallint[] DEFAULT NULL,
  p_pets integer DEFAULT NULL,
  p_payment_mode text DEFAULT NULL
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
  v_pricing_rules jsonb;
  v_min_stay integer;
  v_max_guests integer;
  v_nights integer;
  v_total numeric(10, 2);
  v_commission numeric(8, 2);
  v_campground_active boolean;
  v_campground_id uuid;
  v_plan_code text;
  v_park_payment_mode text;
  v_currency text;
  v_resolved_mode text;
  v_deposit numeric(10, 2);
  v_due_at_park numeric(10, 2);
  v_row public.bookings%ROWTYPE;
  v_earliest date;
  v_party record;
  v_bands jsonb;
  v_capacity integer;
  v_pets integer;
  v_max_pets smallint;
  v_pet_fee_amount numeric(8, 2);
  v_pet_fee_mode text;
  v_pet_fee_total numeric(10, 2);
  v_pet_friendly boolean;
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

  SELECT * INTO v_party
  FROM public.normalize_stay_party(p_guests, p_adults, p_child_ages);
  IF v_party.ok IS NOT TRUE THEN
    RAISE EXCEPTION 'create_booking: invalid party'
      USING ERRCODE = '22023',
            DETAIL = coalesce(v_party.reason, 'invalid_party');
  END IF;

  IF p_pets IS NULL THEN
    v_pets := 0;
  ELSIF p_pets < 0 OR p_pets > 20 THEN
    RAISE EXCEPTION 'create_booking: invalid pet count'
      USING ERRCODE = '22023',
            DETAIL = 'invalid_pets';
  ELSE
    v_pets := p_pets;
  END IF;

  PERFORM public._campy_lock_site_availability(p_site_id);

  v_pending := public._campy_booking_status_id('pending');
  v_cancelled := public._campy_booking_status_id('cancelled');
  IF v_pending IS NULL OR v_cancelled IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing pending/cancelled'
      USING ERRCODE = 'P0001';
  END IF;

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
    s.pricing_rules,
    s.min_stay_nights,
    s.max_guests,
    s.max_pets,
    s.campground_id,
    c.active,
    c.pet_fee_amount,
    c.pet_fee_mode,
    c.plan_code,
    c.payment_mode,
    c.currency
  INTO
    v_price_per_night,
    v_pricing_rules,
    v_min_stay,
    v_max_guests,
    v_max_pets,
    v_campground_id,
    v_campground_active,
    v_pet_fee_amount,
    v_pet_fee_mode,
    v_plan_code,
    v_park_payment_mode,
    v_currency
  FROM public.sites AS s
  JOIN public.campgrounds AS c ON c.id = s.campground_id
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

  v_bands := public.campground_age_bands_snapshot(v_campground_id);

  IF (
       public.site_pricing_rules_has_per_person(coalesce(v_pricing_rules, '{}'::jsonb))
       OR public.age_bands_have_paid_child(v_bands)
     )
     AND v_party.party_set IS NOT TRUE THEN
    RAISE EXCEPTION 'create_booking: guests required for per-person pricing'
      USING ERRCODE = '22023',
            DETAIL = 'guests_required';
  END IF;

  v_capacity := public.stay_party_capacity_count(
    p_guests, p_adults, p_child_ages, v_bands
  );
  IF v_capacity IS NOT NULL AND v_capacity > v_max_guests THEN
    RAISE EXCEPTION 'create_booking: exceeds site max guests'
      USING ERRCODE = '22023',
            DETAIL = 'over_capacity',
            HINT = v_max_guests::text;
  END IF;

  v_pet_friendly := public.campground_is_pet_friendly(v_campground_id);
  IF v_pets > 0 AND v_pet_friendly IS NOT TRUE THEN
    RAISE EXCEPTION 'create_booking: pets not allowed'
      USING ERRCODE = '22023',
            DETAIL = 'pets_not_allowed';
  END IF;
  IF v_pets > 0 AND v_max_pets IS NOT NULL AND v_pets > v_max_pets THEN
    RAISE EXCEPTION 'create_booking: exceeds site max pets'
      USING ERRCODE = '22023',
            DETAIL = 'over_pet_capacity',
            HINT = v_max_pets::text;
  END IF;

  v_total := public.site_stay_total_price(
    v_price_per_night,
    coalesce(v_pricing_rules, '{}'::jsonb),
    p_check_in,
    p_check_out,
    CASE WHEN v_party.party_set THEN v_party.guest_total ELSE NULL END,
    CASE WHEN v_party.party_set THEN v_party.adults ELSE NULL END,
    CASE WHEN v_party.party_set THEN v_party.child_ages ELSE NULL END,
    v_bands,
    v_pets,
    v_pet_fee_amount,
    v_pet_fee_mode
  );
  IF v_total IS NULL THEN
    RAISE EXCEPTION 'create_booking: could not price stay'
      USING ERRCODE = 'P0001';
  END IF;

  v_pet_fee_total := public.stay_pet_fee_total(
    v_pets, v_pet_fee_amount, v_pet_fee_mode, v_nights
  );

  v_resolved_mode := public.campy_resolve_booking_payment_mode(
    v_park_payment_mode, p_payment_mode
  );
  SELECT a.commission_amount, a.deposit_amount, a.amount_due_at_park
    INTO v_commission, v_deposit, v_due_at_park
  FROM public.campy_booking_payment_amounts(
    v_plan_code, v_currency, v_total, v_resolved_mode
  ) AS a;

  INSERT INTO public.bookings AS b (
    user_id,
    site_id,
    check_in,
    check_out,
    total_price,
    status_id,
    commission_amount,
    payment_mode,
    plan_code,
    deposit_amount,
    amount_due_at_park,
    guest_count,
    adult_count,
    child_ages,
    age_bands_snapshot,
    price_base_snapshot,
    pricing_rules_snapshot,
    pet_count,
    pet_fee_snapshot
  )
  VALUES (
    v_user,
    p_site_id,
    p_check_in,
    p_check_out,
    v_total,
    v_pending,
    v_commission,
    v_resolved_mode,
    coalesce(v_plan_code, 'starter'),
    v_deposit,
    v_due_at_park,
    CASE WHEN v_party.party_set THEN v_party.guest_total ELSE NULL END,
    CASE WHEN v_party.party_set THEN v_party.adults ELSE NULL END,
    CASE WHEN v_party.party_set THEN v_party.child_ages ELSE NULL END,
    v_bands,
    v_price_per_night,
    coalesce(v_pricing_rules, '{}'::jsonb),
    v_pets,
    jsonb_build_object(
      'pet_fee_amount', v_pet_fee_amount,
      'pet_fee_mode', v_pet_fee_mode,
      'pet_fee_total', v_pet_fee_total
    )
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

COMMENT ON FUNCTION public.create_booking(
  uuid, date, date, uuid, integer, integer, smallint[], integer, text
) IS
  'Pending hold. Commission, deposit, and amount due at the park come from the campground plan (#231). '
  'p_payment_mode is required when the park payment mode is both.';

REVOKE ALL ON FUNCTION public.create_booking(
  uuid, date, date, uuid, integer, integer, smallint[], integer, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_booking(
  uuid, date, date, uuid, integer, integer, smallint[], integer, text
) FROM anon;
GRANT EXECUTE ON FUNCTION public.create_booking(
  uuid, date, date, uuid, integer, integer, smallint[], integer, text
) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.create_seasonal_booking(
  uuid, uuid, integer, integer, smallint[], integer
);

CREATE OR REPLACE FUNCTION public.create_seasonal_booking(
  p_site_id uuid,
  p_season_id uuid,
  p_guests integer DEFAULT NULL,
  p_adults integer DEFAULT NULL,
  p_child_ages smallint[] DEFAULT NULL,
  p_pets integer DEFAULT NULL,
  p_payment_mode text DEFAULT NULL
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
  v_user uuid;
  v_pending integer;
  v_cancelled integer;
  v_season public.campground_seasons%ROWTYPE;
  v_mode text;
  v_park uuid;
  v_active boolean;
  v_max_guests integer;
  v_max_pets smallint;
  v_rate numeric;
  v_check_in date;
  v_check_out date;
  v_party record;
  v_bands jsonb;
  v_capacity integer;
  v_pets integer;
  v_commission numeric(8, 2);
  v_plan_code text;
  v_park_payment_mode text;
  v_currency text;
  v_resolved_mode text;
  v_deposit numeric(10, 2);
  v_due_at_park numeric(10, 2);
  v_row public.bookings%ROWTYPE;
  v_earliest date;
BEGIN
  v_user := (SELECT auth.uid());
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'create_seasonal_booking: caller not allowed'
      USING ERRCODE = '42501';
  END IF;
  IF NOT public._campy_profile_is_live(v_user) THEN
    RAISE EXCEPTION 'create_seasonal_booking: guest profile soft-deleted'
      USING ERRCODE = 'U0001';
  END IF;
  IF p_site_id IS NULL OR p_season_id IS NULL THEN
    RAISE EXCEPTION 'create_seasonal_booking: site and season required'
      USING ERRCODE = '22023', DETAIL = 'invalid_args';
  END IF;

  SELECT * INTO v_party
  FROM public.normalize_stay_party(p_guests, p_adults, p_child_ages);
  IF v_party.ok IS NOT TRUE THEN
    RAISE EXCEPTION 'create_seasonal_booking: invalid party'
      USING ERRCODE = '22023',
            DETAIL = coalesce(v_party.reason, 'invalid_party');
  END IF;

  IF p_pets IS NULL THEN
    v_pets := 0;
  ELSIF p_pets < 0 OR p_pets > 20 THEN
    RAISE EXCEPTION 'create_seasonal_booking: invalid pet count'
      USING ERRCODE = '22023', DETAIL = 'invalid_pets';
  ELSE
    v_pets := p_pets;
  END IF;

  PERFORM public._campy_lock_site_availability(p_site_id);
  PERFORM public.release_expired_seasonal_renewal_holds_for_site(p_site_id);

  v_pending := public._campy_booking_status_id('pending');
  v_cancelled := public._campy_booking_status_id('cancelled');
  IF v_pending IS NULL OR v_cancelled IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing pending/cancelled'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT se.* INTO v_season
  FROM public.campground_seasons AS se
  WHERE se.id = p_season_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'create_seasonal_booking: season not found'
      USING ERRCODE = 'P0002';
  END IF;
  IF v_season.active IS NOT TRUE THEN
    RAISE EXCEPTION 'create_seasonal_booking: season is not active'
      USING ERRCODE = '22023', DETAIL = 'season_inactive';
  END IF;

  v_earliest := (timezone('utc', now()))::date - 1;
  IF v_season.start_date < v_earliest THEN
    RAISE EXCEPTION 'create_seasonal_booking: season start in the past'
      USING ERRCODE = '22023', DETAIL = 'in_past';
  END IF;

  v_check_in := v_season.start_date;
  v_check_out := v_season.end_date + 1;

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
        && daterange(v_check_in, v_check_out, '[)');

  SELECT s.stay_mode, s.campground_id, s.max_guests, s.max_pets, c.active,
         c.plan_code, c.payment_mode, c.currency
    INTO v_mode, v_park, v_max_guests, v_max_pets, v_active,
         v_plan_code, v_park_payment_mode, v_currency
  FROM public.sites AS s
  JOIN public.campgrounds AS c ON c.id = s.campground_id
  WHERE s.id = p_site_id;

  IF NOT FOUND OR v_active IS NOT TRUE THEN
    RAISE EXCEPTION 'create_seasonal_booking: site not found or inactive park'
      USING ERRCODE = 'P0002';
  END IF;
  IF v_park IS DISTINCT FROM v_season.campground_id THEN
    RAISE EXCEPTION 'create_seasonal_booking: season park mismatch'
      USING ERRCODE = '22023', DETAIL = 'season_park_mismatch';
  END IF;
  IF v_mode IS NULL OR v_mode NOT IN ('seasonal', 'both') THEN
    RAISE EXCEPTION 'create_seasonal_booking: site is not seasonal-eligible'
      USING ERRCODE = '22023', DETAIL = 'site_not_seasonal';
  END IF;

  v_rate := public.seasonal_effective_rate(p_season_id, p_site_id);
  IF v_rate IS NULL THEN
    RAISE EXCEPTION 'create_seasonal_booking: seasonal rate missing'
      USING ERRCODE = '22023', DETAIL = 'missing_rate';
  END IF;

  IF public.site_dates_blocked(p_site_id, v_check_in, v_check_out) THEN
    RAISE EXCEPTION 'create_seasonal_booking: dates blocked (site_dates_blocked)'
      USING ERRCODE = 'U0004',
            HINT = 'Choose a season that is not owner-blocked.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.bookings AS b
    WHERE b.site_id = p_site_id
      AND b.status_id IN (1, 2, 5)
      AND daterange(b.check_in, b.check_out, '[)')
          && daterange(v_check_in, v_check_out, '[)')
      AND (
        b.status_id = 2
        OR (
          b.status_id = 1
          AND (b.hold_expires_at IS NULL OR b.hold_expires_at > now())
        )
        OR (
          b.status_id = 5
          AND public.seasonal_renewal_hold_is_live(b.id)
        )
      )
  ) THEN
    RAISE EXCEPTION 'conflicting key value violates exclusion constraint "bookings_no_overlap"'
      USING ERRCODE = '23P01';
  END IF;

  v_bands := public.campground_age_bands_snapshot(v_park);
  v_capacity := public.stay_party_capacity_count(
    p_guests, p_adults, p_child_ages, v_bands
  );
  IF v_capacity IS NOT NULL AND v_capacity > v_max_guests THEN
    RAISE EXCEPTION 'create_seasonal_booking: exceeds site max guests'
      USING ERRCODE = '22023',
            DETAIL = 'over_capacity',
            HINT = v_max_guests::text;
  END IF;

  IF v_pets > 0 AND public.campground_is_pet_friendly(v_park) IS NOT TRUE THEN
    RAISE EXCEPTION 'create_seasonal_booking: pets not allowed'
      USING ERRCODE = '22023', DETAIL = 'pets_not_allowed';
  END IF;
  IF v_pets > 0 AND v_max_pets IS NOT NULL AND v_pets > v_max_pets THEN
    RAISE EXCEPTION 'create_seasonal_booking: exceeds site max pets'
      USING ERRCODE = '22023',
            DETAIL = 'over_pet_capacity',
            HINT = v_max_pets::text;
  END IF;

  v_resolved_mode := public.campy_resolve_booking_payment_mode(
    v_park_payment_mode, p_payment_mode
  );
  SELECT a.commission_amount, a.deposit_amount, a.amount_due_at_park
    INTO v_commission, v_deposit, v_due_at_park
  FROM public.campy_booking_payment_amounts(
    v_plan_code, v_currency, v_rate, v_resolved_mode
  ) AS a;

  INSERT INTO public.bookings AS b (
    user_id,
    site_id,
    check_in,
    check_out,
    total_price,
    status_id,
    commission_amount,
    payment_mode,
    plan_code,
    deposit_amount,
    amount_due_at_park,
    guest_count,
    adult_count,
    child_ages,
    age_bands_snapshot,
    pet_count,
    pet_fee_snapshot,
    stay_type,
    season_id
  ) VALUES (
    v_user,
    p_site_id,
    v_check_in,
    v_check_out,
    v_rate,
    v_pending,
    v_commission,
    v_resolved_mode,
    coalesce(v_plan_code, 'starter'),
    v_deposit,
    v_due_at_park,
    CASE WHEN v_party.party_set THEN v_party.guest_total ELSE NULL END,
    CASE WHEN v_party.party_set THEN v_party.adults ELSE NULL END,
    CASE WHEN v_party.party_set THEN v_party.child_ages ELSE NULL END,
    v_bands,
    v_pets,
    jsonb_build_object(
      'pet_fee_amount', 0,
      'pet_fee_mode', 'per_stay',
      'pet_fee_total', 0
    ),
    'seasonal',
    p_season_id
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

COMMENT ON FUNCTION public.create_seasonal_booking(
  uuid, uuid, integer, integer, smallint[], integer, text
) IS
  'Guest seasonal hold. Plan commission and pay-at-park amounts (#231).';

REVOKE ALL ON FUNCTION public.create_seasonal_booking(
  uuid, uuid, integer, integer, smallint[], integer, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_seasonal_booking(
  uuid, uuid, integer, integer, smallint[], integer, text
) FROM anon;
GRANT EXECUTE ON FUNCTION public.create_seasonal_booking(
  uuid, uuid, integer, integer, smallint[], integer, text
) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.list_campground_bookings_for_ops(uuid);

CREATE FUNCTION public.list_campground_bookings_for_ops(
  p_campground_id uuid
)
RETURNS TABLE (
  id uuid,
  user_id uuid,
  site_id uuid,
  site_name text,
  check_in date,
  check_out date,
  nights integer,
  total_price numeric,
  status_name text,
  hold_expires_at timestamptz,
  pending_since timestamptz,
  guest_count integer,
  adult_count integer,
  child_ages smallint[],
  age_bands_snapshot jsonb,
  pet_count integer,
  pet_fee_snapshot jsonb,
  pricing_rules_snapshot jsonb,
  stay_type text,
  created_at timestamptz,
  guest_full_name text,
  guest_email text,
  guest_deleted boolean,
  payment_mode text,
  plan_code text,
  deposit_amount numeric,
  amount_due_at_park numeric,
  paid_at_park_at timestamptz,
  deposit_refund_due boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_campground_id IS NULL OR NOT public.can_manage_campground(p_campground_id) THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.campgrounds AS c WHERE c.id = p_campground_id
  ) THEN
    RAISE EXCEPTION 'campground not found'
      USING ERRCODE = 'P0002';
  END IF;

  RETURN QUERY
  SELECT
    b.id,
    b.user_id,
    b.site_id,
    s.name,
    b.check_in,
    b.check_out,
    b.nights,
    b.total_price,
    bs.name,
    b.hold_expires_at,
    b.pending_since,
    b.guest_count::integer,
    b.adult_count::integer,
    b.child_ages,
    b.age_bands_snapshot,
    b.pet_count::integer,
    b.pet_fee_snapshot,
    b.pricing_rules_snapshot,
    b.stay_type,
    b.created_at,
    CASE WHEN p.deleted_at IS NOT NULL THEN NULL ELSE NULLIF(btrim(p.full_name), '') END,
    CASE WHEN p.deleted_at IS NOT NULL THEN NULL ELSE NULLIF(btrim(p.email), '') END,
    (p.deleted_at IS NOT NULL),
    b.payment_mode,
    b.plan_code,
    b.deposit_amount,
    b.amount_due_at_park,
    b.paid_at_park_at,
    b.deposit_refund_due
  FROM public.bookings AS b
  INNER JOIN public.sites AS s ON s.id = b.site_id
  INNER JOIN public.booking_statuses AS bs ON bs.id = b.status_id
  LEFT JOIN public.profiles AS p ON p.id = b.user_id
  WHERE s.campground_id = p_campground_id
  ORDER BY b.check_in DESC, b.created_at DESC, b.id DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_campground_bookings_for_ops(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_campground_bookings_for_ops(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.list_campground_bookings_for_ops(uuid) TO authenticated;

COMMENT ON FUNCTION public.list_campground_bookings_for_ops(uuid) IS
  'Park-ops booking list (#196/#193/#231). Includes pay-at-park amounts and marks.';

CREATE OR REPLACE FUNCTION public.confirm_pay_at_park_booking(p_booking_id uuid)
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
  v_row public.bookings%ROWTYPE;
  v_pending integer;
  v_confirmed integer;
  v_cancelled integer;
BEGIN
  v_jwt := (SELECT auth.uid());
  IF v_jwt IS NULL THEN
    RAISE EXCEPTION 'auth required' USING ERRCODE = '42501';
  END IF;
  IF p_booking_id IS NULL THEN
    RAISE EXCEPTION 'booking id required' USING ERRCODE = '22023', DETAIL = 'invalid_args';
  END IF;

  v_pending := public._campy_booking_status_id('pending');
  v_confirmed := public._campy_booking_status_id('confirmed');
  v_cancelled := public._campy_booking_status_id('cancelled');

  SELECT b.* INTO v_row FROM public.bookings AS b WHERE b.id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'booking not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.user_id IS DISTINCT FROM v_jwt THEN
    RAISE EXCEPTION 'not your booking' USING ERRCODE = '42501';
  END IF;
  IF NOT public._campy_profile_is_live(v_jwt) THEN
    RAISE EXCEPTION 'guest profile soft-deleted' USING ERRCODE = 'U0001';
  END IF;
  IF v_row.payment_mode IS DISTINCT FROM 'pay_at_park' OR coalesce(v_row.deposit_amount, 0) <> 0 THEN
    RAISE EXCEPTION 'confirm without deposit is only for a zero-deposit pay-at-park hold'
      USING ERRCODE = '22023', DETAIL = 'deposit_required';
  END IF;

  IF v_row.status_id IS DISTINCT FROM v_pending THEN
    RAISE EXCEPTION 'booking not pending' USING ERRCODE = '22023', DETAIL = 'not_pending';
  END IF;

  IF v_row.hold_expires_at IS NOT NULL AND v_row.hold_expires_at <= clock_timestamp() THEN
    UPDATE public.bookings AS b
    SET status_id = v_cancelled, hold_expires_at = NULL, updated_at = clock_timestamp()
    WHERE b.id = v_row.id
    RETURNING b.* INTO v_row;
    RETURN QUERY SELECT v_row.id, v_row.user_id, v_row.site_id, v_row.check_in, v_row.check_out,
      v_row.nights, v_row.total_price, v_row.status_id, 'cancelled'::text, v_row.hold_expires_at,
      v_row.pending_since, v_row.created_at, v_row.updated_at, 'hold_expired'::text;
    RETURN;
  END IF;

  UPDATE public.bookings AS b
  SET status_id = v_confirmed, hold_expires_at = NULL, updated_at = clock_timestamp()
  WHERE b.id = v_row.id
  RETURNING b.* INTO v_row;

  RETURN QUERY SELECT v_row.id, v_row.user_id, v_row.site_id, v_row.check_in, v_row.check_out,
    v_row.nights, v_row.total_price, v_row.status_id, 'confirmed'::text, v_row.hold_expires_at,
    v_row.pending_since, v_row.created_at, v_row.updated_at, 'confirmed'::text;
END;
$$;

COMMENT ON FUNCTION public.confirm_pay_at_park_booking(uuid) IS
  'Guest confirms a Pro pay-at-park hold with no deposit (#231). No Stripe.';

REVOKE ALL ON FUNCTION public.confirm_pay_at_park_booking(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.confirm_pay_at_park_booking(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.confirm_pay_at_park_booking(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_pay_at_park_booking(
  p_booking_id uuid,
  p_mark text
)
RETURNS TABLE (
  booking_id uuid,
  status_name text,
  paid_at_park_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_booking public.bookings%ROWTYPE;
  v_site_id uuid;
  v_campground_id uuid;
  v_status text;
  v_mark text := lower(btrim(coalesce(p_mark, '')));
  v_no_show integer;
  v_tz text;
  v_today date;
BEGIN
  IF p_booking_id IS NULL OR v_mark NOT IN ('no_show', 'paid_at_park') THEN
    RAISE EXCEPTION 'invalid mark' USING ERRCODE = '22023', DETAIL = 'invalid_args';
  END IF;

  SELECT b.site_id INTO v_site_id FROM public.bookings AS b WHERE b.id = p_booking_id;
  IF v_site_id IS NULL THEN
    RAISE EXCEPTION 'booking not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT s.campground_id INTO v_campground_id FROM public.sites AS s WHERE s.id = v_site_id;
  IF v_campground_id IS NULL OR NOT public.can_manage_campground(v_campground_id) THEN
    RAISE EXCEPTION 'park_ops required' USING ERRCODE = '42501';
  END IF;

  PERFORM public._campy_lock_site_availability(v_site_id);

  SELECT b.* INTO v_booking FROM public.bookings AS b WHERE b.id = p_booking_id FOR UPDATE;
  IF v_booking.id IS NULL THEN
    RAISE EXCEPTION 'booking not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_booking.site_id IS DISTINCT FROM v_site_id THEN
    RAISE EXCEPTION 'booking site changed'
      USING ERRCODE = '40001',
            DETAIL = 'site_changed';
  END IF;
  IF v_booking.payment_mode IS DISTINCT FROM 'pay_at_park' THEN
    RAISE EXCEPTION 'not a pay-at-park booking' USING ERRCODE = '22023', DETAIL = 'not_pay_at_park';
  END IF;

  SELECT bs.name INTO v_status FROM public.booking_statuses AS bs WHERE bs.id = v_booking.status_id;
  IF v_status IS DISTINCT FROM 'confirmed' THEN
    RAISE EXCEPTION 'booking not confirmed' USING ERRCODE = '22023', DETAIL = 'not_confirmed';
  END IF;

  IF v_mark = 'paid_at_park' THEN
    UPDATE public.bookings AS b
    SET paid_at_park_at = coalesce(b.paid_at_park_at, clock_timestamp()),
        updated_at = clock_timestamp()
    WHERE b.id = v_booking.id
    RETURNING b.* INTO v_booking;
    RETURN QUERY SELECT v_booking.id, 'confirmed'::text, v_booking.paid_at_park_at;
    RETURN;
  END IF;

  IF v_booking.paid_at_park_at IS NOT NULL THEN
    RAISE EXCEPTION 'booking already paid at park'
      USING ERRCODE = '22023',
            DETAIL = 'already_paid_at_park';
  END IF;

  SELECT c.timezone INTO v_tz
  FROM public.campgrounds AS c
  WHERE c.id = v_campground_id;
  v_today := (timezone(coalesce(v_tz, 'America/Toronto'), clock_timestamp()))::date;
  IF v_today < v_booking.check_in THEN
    RAISE EXCEPTION 'no-show is only allowed on or after check-in'
      USING ERRCODE = '22023',
            DETAIL = 'before_check_in';
  END IF;

  v_no_show := public._campy_booking_status_id('no_show');
  IF v_no_show IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing no_show' USING ERRCODE = 'P0001';
  END IF;

  -- no_show is outside bookings_no_overlap, so remaining nights free.
  UPDATE public.bookings AS b
  SET status_id = v_no_show, hold_expires_at = NULL, updated_at = clock_timestamp()
  WHERE b.id = v_booking.id
  RETURNING b.* INTO v_booking;

  RETURN QUERY SELECT v_booking.id, 'no_show'::text, v_booking.paid_at_park_at;
END;
$$;

COMMENT ON FUNCTION public.mark_pay_at_park_booking(uuid, text) IS
  'Park owner, support admin, or platform admin marks a confirmed pay-at-park booking '
  'no_show or paid_at_park (#231). no_show frees the remaining nights.';

REVOKE ALL ON FUNCTION public.mark_pay_at_park_booking(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.mark_pay_at_park_booking(uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.mark_pay_at_park_booking(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.cancel_my_confirmed_booking(p_booking_id uuid)
RETURNS TABLE (
  booking_id uuid,
  status_name text,
  actor_role text,
  reason text,
  cancelled_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_jwt uuid;
  v_booking public.bookings%ROWTYPE;
  v_site_id uuid;
  v_user_id uuid;
  v_campground_id uuid;
  v_block text;
  v_cancelled integer;
  v_created_at timestamptz;
  v_refundable boolean;
BEGIN
  v_jwt := (SELECT auth.uid());
  IF v_jwt IS NULL THEN
    RAISE EXCEPTION 'auth required'
      USING ERRCODE = '42501';
  END IF;

  IF p_booking_id IS NULL THEN
    RAISE EXCEPTION 'booking id required'
      USING ERRCODE = '22023',
            DETAIL = 'invalid_args';
  END IF;

  -- Read site_id before locking, then lock the site before the booking row.
  -- move_booking_site locks the site first; the opposite order can deadlock.
  SELECT b.site_id, b.user_id
    INTO v_site_id, v_user_id
  FROM public.bookings AS b
  WHERE b.id = p_booking_id;

  IF v_site_id IS NULL THEN
    RAISE EXCEPTION 'booking not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_user_id IS DISTINCT FROM v_jwt THEN
    RAISE EXCEPTION 'not your booking'
      USING ERRCODE = '42501';
  END IF;

  PERFORM public._campy_lock_site_availability(v_site_id);

  SELECT b.* INTO v_booking
  FROM public.bookings AS b
  WHERE b.id = p_booking_id
  FOR UPDATE;

  IF v_booking.id IS NULL THEN
    RAISE EXCEPTION 'booking not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_booking.site_id IS DISTINCT FROM v_site_id THEN
    RAISE EXCEPTION 'booking site changed'
      USING ERRCODE = '40001',
            DETAIL = 'site_changed';
  END IF;

  IF v_booking.user_id IS DISTINCT FROM v_jwt THEN
    RAISE EXCEPTION 'not your booking'
      USING ERRCODE = '42501';
  END IF;

  v_block := public._campy_confirmed_booking_cancellable(v_booking);
  IF v_block IS NOT NULL THEN
    RAISE EXCEPTION 'booking cannot be cancelled'
      USING ERRCODE = '22023',
            DETAIL = v_block;
  END IF;

  SELECT s.campground_id INTO v_campground_id
  FROM public.sites AS s
  WHERE s.id = v_booking.site_id;

  IF v_campground_id IS NULL THEN
    RAISE EXCEPTION 'booking not found'
      USING ERRCODE = 'P0002';
  END IF;

  v_cancelled := public._campy_booking_status_id('cancelled');
  UPDATE public.bookings AS b
  SET
    status_id = v_cancelled,
    hold_expires_at = NULL,
    updated_at = clock_timestamp()
  WHERE b.id = v_booking.id;

  v_refundable := public._campy_cancel_deposit_refundable(v_booking, 'guest');

  UPDATE public.bookings AS b
  SET deposit_refund_due = v_refundable
  WHERE b.id = v_booking.id;

  INSERT INTO public.booking_cancellations (
    booking_id,
    campground_id,
    actor_id,
    actor_role,
    reason,
    deposit_refundable
  ) VALUES (
    v_booking.id,
    v_campground_id,
    v_jwt,
    'guest',
    NULL,
    v_refundable
  )
  RETURNING created_at INTO v_created_at;

  RETURN QUERY
  SELECT v_booking.id, 'cancelled'::text, 'guest'::text, NULL::text, v_created_at;
END;
$$;


COMMENT ON FUNCTION public.cancel_my_confirmed_booking(uuid) IS
  'Guest cancels their own upcoming confirmed booking (#233). Flags pay-at-park deposit refund from country rules (#231).';

REVOKE ALL ON FUNCTION public.cancel_my_confirmed_booking(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cancel_my_confirmed_booking(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.cancel_my_confirmed_booking(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.park_cancel_confirmed_booking(
  p_booking_id uuid,
  p_reason text
)
RETURNS TABLE (
  booking_id uuid,
  status_name text,
  actor_role text,
  reason text,
  cancelled_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_jwt uuid;
  v_booking public.bookings%ROWTYPE;
  v_site_id uuid;
  v_campground_id uuid;
  v_block text;
  v_cancelled integer;
  v_reason text;
  v_role text;
  v_created_at timestamptz;
  v_refundable boolean;
BEGIN
  v_jwt := (SELECT auth.uid());
  IF v_jwt IS NULL THEN
    RAISE EXCEPTION 'auth required'
      USING ERRCODE = '42501';
  END IF;

  IF p_booking_id IS NULL THEN
    RAISE EXCEPTION 'booking id required'
      USING ERRCODE = '22023',
            DETAIL = 'invalid_args';
  END IF;

  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'reason required'
      USING ERRCODE = '22023',
            DETAIL = 'reason_required';
  END IF;
  IF char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'reason too long'
      USING ERRCODE = '22023',
            DETAIL = 'reason_too_long';
  END IF;

  -- Same lock order as move_booking_site: site availability, then booking row.
  SELECT b.site_id INTO v_site_id
  FROM public.bookings AS b
  WHERE b.id = p_booking_id;

  IF v_site_id IS NULL THEN
    RAISE EXCEPTION 'booking not found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT s.campground_id INTO v_campground_id
  FROM public.sites AS s
  WHERE s.id = v_site_id;

  IF v_campground_id IS NULL
     OR NOT public.can_manage_campground(v_campground_id) THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  IF public.is_platform_admin() THEN
    v_role := 'platform_admin';
  ELSIF public.is_support_admin() THEN
    v_role := 'admin';
  ELSE
    v_role := 'owner';
  END IF;

  PERFORM public._campy_lock_site_availability(v_site_id);

  SELECT b.* INTO v_booking
  FROM public.bookings AS b
  WHERE b.id = p_booking_id
  FOR UPDATE;

  IF v_booking.id IS NULL THEN
    RAISE EXCEPTION 'booking not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_booking.site_id IS DISTINCT FROM v_site_id THEN
    RAISE EXCEPTION 'booking site changed'
      USING ERRCODE = '40001',
            DETAIL = 'site_changed';
  END IF;

  SELECT s.campground_id INTO v_campground_id
  FROM public.sites AS s
  WHERE s.id = v_booking.site_id;

  IF v_campground_id IS NULL
     OR NOT public.can_manage_campground(v_campground_id) THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  v_block := public._campy_confirmed_booking_cancellable(v_booking);
  IF v_block IS NOT NULL THEN
    RAISE EXCEPTION 'booking cannot be cancelled'
      USING ERRCODE = '22023',
            DETAIL = v_block;
  END IF;

  v_cancelled := public._campy_booking_status_id('cancelled');
  UPDATE public.bookings AS b
  SET
    status_id = v_cancelled,
    hold_expires_at = NULL,
    updated_at = clock_timestamp()
  WHERE b.id = v_booking.id;

  v_refundable := public._campy_cancel_deposit_refundable(v_booking, v_role);

  UPDATE public.bookings AS b
  SET deposit_refund_due = v_refundable
  WHERE b.id = v_booking.id;

  INSERT INTO public.booking_cancellations (
    booking_id,
    campground_id,
    actor_id,
    actor_role,
    reason,
    deposit_refundable
  ) VALUES (
    v_booking.id,
    v_campground_id,
    v_jwt,
    v_role,
    v_reason,
    v_refundable
  )
  RETURNING created_at INTO v_created_at;

  RETURN QUERY
  SELECT v_booking.id, 'cancelled'::text, v_role, v_reason, v_created_at;
END;
$$;


COMMENT ON FUNCTION public.park_cancel_confirmed_booking(uuid, text) IS
  'Park cancel (#233). Pay-at-park deposit is always flagged refundable (#231).';

REVOKE ALL ON FUNCTION public.park_cancel_confirmed_booking(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.park_cancel_confirmed_booking(uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.park_cancel_confirmed_booking(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.move_booking_site(
  p_booking_id uuid,
  p_target_site_id uuid,
  p_keep_price boolean DEFAULT true,
  p_reason text DEFAULT NULL
)
RETURNS TABLE (
  booking_id uuid,
  site_id uuid,
  total_price numeric,
  price_kept boolean,
  move_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_booking public.bookings%ROWTYPE;
  v_from_site uuid;
  v_to_site uuid;
  v_campground_id uuid;
  v_reason text;
  v_block text;
  v_quote numeric;
  v_old_total numeric(10, 2);
  v_new_total numeric(10, 2);
  v_keep boolean;
  v_price numeric(10, 2);
  v_rules jsonb;
  v_commission numeric(8, 2);
  v_plan_code text;
  v_currency text;
  v_deposit numeric(10, 2);
  v_due_at_park numeric(10, 2);
  v_move_id uuid;
  v_pending integer;
  v_cancelled integer;
  v_lock_a uuid;
  v_lock_b uuid;
BEGIN
  IF p_target_site_id IS NULL THEN
    RAISE EXCEPTION 'target site required'
      USING ERRCODE = '22023',
            DETAIL = 'invalid_site';
  END IF;

  v_booking := public._campy_booking_site_move_load(p_booking_id);
  v_from_site := v_booking.site_id;
  v_to_site := p_target_site_id;

  -- Reject a missing, same, or other-campground target before taking its lock.
  SELECT s.campground_id INTO v_campground_id
  FROM public.sites AS s
  WHERE s.id = v_from_site;

  IF NOT EXISTS (
    SELECT 1 FROM public.sites AS s WHERE s.id = v_to_site
  ) THEN
    RAISE EXCEPTION 'target site not found'
      USING ERRCODE = 'P0002',
            DETAIL = 'site_not_found';
  END IF;

  IF v_to_site IS NOT DISTINCT FROM v_from_site THEN
    RAISE EXCEPTION 'target site refused'
      USING ERRCODE = '22023',
            DETAIL = 'same_site';
  END IF;

  IF (
    SELECT s.campground_id FROM public.sites AS s WHERE s.id = v_to_site
  ) IS DISTINCT FROM v_campground_id THEN
    RAISE EXCEPTION 'target site refused'
      USING ERRCODE = '22023',
            DETAIL = 'other_campground';
  END IF;

  -- Lock sites in uuid order so two opposite moves cannot deadlock.
  IF v_from_site < v_to_site THEN
    v_lock_a := v_from_site;
    v_lock_b := v_to_site;
  ELSE
    v_lock_a := v_to_site;
    v_lock_b := v_from_site;
  END IF;
  PERFORM public._campy_lock_site_availability(v_lock_a);
  IF v_lock_b IS DISTINCT FROM v_lock_a THEN
    PERFORM public._campy_lock_site_availability(v_lock_b);
  END IF;

  SELECT b.* INTO v_booking
  FROM public.bookings AS b
  WHERE b.id = p_booking_id
  FOR UPDATE;

  -- Re-check eligibility after the row lock.
  v_booking := public._campy_booking_site_move_load(p_booking_id);

  IF v_booking.site_id IS DISTINCT FROM v_from_site THEN
    RAISE EXCEPTION 'booking site changed'
      USING ERRCODE = '40001',
            DETAIL = 'site_changed';
  END IF;

  v_pending := public._campy_booking_status_id('pending');
  v_cancelled := public._campy_booking_status_id('cancelled');

  UPDATE public.bookings AS b
  SET
    status_id = v_cancelled,
    hold_expires_at = NULL,
    updated_at = clock_timestamp()
  WHERE b.site_id = v_to_site
    AND b.status_id = v_pending
    AND b.hold_expires_at IS NOT NULL
    AND b.hold_expires_at <= clock_timestamp()
    AND daterange(b.check_in, b.check_out, '[)')
        && daterange(v_booking.check_in, v_booking.check_out, '[)');

  v_block := public._campy_booking_site_move_block_reason(v_booking, v_to_site);
  IF v_block IS NOT NULL THEN
    IF v_block = 'unavailable' THEN
      RAISE EXCEPTION 'target site unavailable'
        USING ERRCODE = 'U0004',
              DETAIL = 'unavailable';
    END IF;
    RAISE EXCEPTION 'target site refused'
      USING ERRCODE = '22023',
            DETAIL = v_block;
  END IF;

  v_keep := coalesce(p_keep_price, true);
  v_old_total := v_booking.total_price;
  v_quote := public._campy_booking_site_move_quote(v_booking, v_to_site);

  IF v_keep THEN
    v_new_total := v_old_total;
  ELSE
    v_new_total := v_quote;
    SELECT
      s.price_per_night_base,
      coalesce(s.pricing_rules, '{}'::jsonb),
      c.plan_code,
      c.currency
    INTO v_price, v_rules, v_plan_code, v_currency
    FROM public.sites AS s
    JOIN public.campgrounds AS c ON c.id = s.campground_id
    WHERE s.id = v_to_site;

    IF v_booking.payment_mode = 'pay_at_park'
       AND v_booking.status_id = public._campy_booking_status_id('confirmed') THEN
      -- The online deposit was already collected. Keep it and re-quote only
      -- what is still due at the park.
      v_commission := coalesce(v_booking.commission_amount, v_booking.deposit_amount, 0);
      v_deposit := coalesce(v_booking.deposit_amount, 0);
      v_due_at_park := round(greatest(v_new_total - v_deposit, 0), 2);
    ELSE
      SELECT a.commission_amount, a.deposit_amount, a.amount_due_at_park
        INTO v_commission, v_deposit, v_due_at_park
      FROM public.campy_booking_payment_amounts(
        coalesce(v_booking.plan_code, v_plan_code),
        v_currency,
        v_new_total,
        v_booking.payment_mode
      ) AS a;
    END IF;

    UPDATE public.bookings AS b
    SET
      site_id = v_to_site,
      total_price = v_new_total,
      commission_amount = v_commission,
      deposit_amount = v_deposit,
      amount_due_at_park = v_due_at_park,
      price_base_snapshot = v_price,
      pricing_rules_snapshot = v_rules,
      updated_at = clock_timestamp()
    WHERE b.id = v_booking.id;
  END IF;

  IF v_keep THEN
    UPDATE public.bookings AS b
    SET
      site_id = v_to_site,
      updated_at = clock_timestamp()
    WHERE b.id = v_booking.id;
  END IF;

  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  IF v_reason IS NOT NULL AND char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'reason too long'
      USING ERRCODE = '22023',
            DETAIL = 'reason_too_long';
  END IF;

  INSERT INTO public.booking_site_moves (
    booking_id,
    campground_id,
    from_site_id,
    to_site_id,
    actor_id,
    price_kept,
    old_total,
    new_total,
    reason
  ) VALUES (
    v_booking.id,
    v_campground_id,
    v_from_site,
    v_to_site,
    (SELECT auth.uid()),
    v_keep,
    v_old_total,
    v_new_total,
    v_reason
  )
  RETURNING id INTO v_move_id;

  RETURN QUERY
  SELECT v_booking.id, v_to_site, v_new_total, v_keep, v_move_id;
END;
$$;


COMMENT ON FUNCTION public.move_booking_site(uuid, uuid, boolean, text) IS
  'Move a live booking (#222). Re-quote uses the booking plan commission (#231).';

REVOKE ALL ON FUNCTION public.move_booking_site(uuid, uuid, boolean, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.move_booking_site(uuid, uuid, boolean, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.move_booking_site(uuid, uuid, boolean, text) TO authenticated;

COMMIT;

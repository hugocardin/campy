-- Effective nightly price from sites.pricing_rules when search/booking has dates
-- (#24 parked from #40). Without dates, guest search keeps price_per_night_base.
-- Recognized rules: weekend (Fri/Sat), season/seasons (MM-DD ranges).
-- per-person keys ignored until guest-count filter (#24 §2 follow-up).
-- Keep TS lib/site-effective-price.ts in sync.

BEGIN;

-- ---------------------------------------------------------------------------
-- Helpers: per-night / stay total / average nightly
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.site_price_for_night(
  p_base numeric,
  p_rules jsonb,
  p_night date
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_price numeric;
  v_md integer;
  v_season jsonb;
  v_seasons jsonb;
  v_item jsonb;
  v_start text;
  v_end text;
  v_start_md integer;
  v_end_md integer;
  v_amount numeric;
  v_mult numeric;
  v_weekend jsonb;
  v_iso_dow integer;
BEGIN
  IF p_base IS NULL OR p_base < 0 OR p_night IS NULL THEN
    RETURN NULL;
  END IF;

  v_price := round(p_base, 2);

  IF p_rules IS NULL OR jsonb_typeof(p_rules) IS DISTINCT FROM 'object' THEN
    RETURN v_price;
  END IF;

  v_md := (EXTRACT(MONTH FROM p_night)::integer * 100)
    + EXTRACT(DAY FROM p_night)::integer;

  v_season := p_rules -> 'season';
  v_seasons := p_rules -> 'seasons';
  IF v_seasons IS NULL THEN
    v_seasons := v_season;
  ELSIF v_season IS NOT NULL THEN
    -- Prefer seasons when both present; still allow singular season alone.
    NULL;
  END IF;

  IF v_seasons IS NOT NULL THEN
    IF jsonb_typeof(v_seasons) = 'object' THEN
      v_seasons := jsonb_build_array(v_seasons);
    END IF;
    IF jsonb_typeof(v_seasons) = 'array' THEN
      FOR v_item IN SELECT value FROM jsonb_array_elements(v_seasons)
      LOOP
        IF jsonb_typeof(v_item) IS DISTINCT FROM 'object' THEN
          CONTINUE;
        END IF;
        v_start := nullif(btrim(v_item ->> 'start'), '');
        v_end := nullif(btrim(v_item ->> 'end'), '');
        IF v_start IS NULL OR v_end IS NULL
           OR v_start !~ '^\d{2}-\d{2}$'
           OR v_end !~ '^\d{2}-\d{2}$' THEN
          CONTINUE;
        END IF;
        BEGIN
          -- Probe non-leap year for MM-DD validity.
          PERFORM to_date('2021-' || v_start, 'YYYY-MM-DD');
          PERFORM to_date('2021-' || v_end, 'YYYY-MM-DD');
        EXCEPTION
          WHEN others THEN
            CONTINUE;
        END;
        v_start_md := (substring(v_start from 1 for 2)::integer * 100)
          + substring(v_start from 4 for 2)::integer;
        v_end_md := (substring(v_end from 1 for 2)::integer * 100)
          + substring(v_end from 4 for 2)::integer;

        IF (v_start_md <= v_end_md AND v_md BETWEEN v_start_md AND v_end_md)
           OR (v_start_md > v_end_md
               AND (v_md >= v_start_md OR v_md <= v_end_md)) THEN
          v_amount := NULL;
          v_mult := NULL;
          BEGIN
            v_amount := NULLIF(v_item ->> 'amount', '')::numeric;
          EXCEPTION
            WHEN others THEN
              v_amount := NULL;
          END;
          BEGIN
            v_mult := NULLIF(v_item ->> 'multiplier', '')::numeric;
          EXCEPTION
            WHEN others THEN
              v_mult := NULL;
          END;
          IF v_amount IS NOT NULL AND v_amount > 0 THEN
            v_price := round(v_amount, 2);
          ELSIF v_mult IS NOT NULL AND v_mult > 0 THEN
            v_price := round(v_price * v_mult, 2);
          END IF;
          EXIT; -- first matching season wins
        END IF;
      END LOOP;
    END IF;
  END IF;

  v_weekend := p_rules -> 'weekend';
  IF v_weekend IS NOT NULL AND jsonb_typeof(v_weekend) = 'object' THEN
    v_iso_dow := EXTRACT(ISODOW FROM p_night)::integer; -- Mon=1 … Sun=7
    IF v_iso_dow IN (5, 6) THEN
      v_amount := NULL;
      v_mult := NULL;
      BEGIN
        v_amount := NULLIF(v_weekend ->> 'amount', '')::numeric;
      EXCEPTION
        WHEN others THEN
          v_amount := NULL;
      END;
      BEGIN
        v_mult := NULLIF(v_weekend ->> 'multiplier', '')::numeric;
      EXCEPTION
        WHEN others THEN
          v_mult := NULL;
      END;
      IF v_amount IS NOT NULL AND v_amount > 0 THEN
        v_price := round(v_amount, 2);
      ELSIF v_mult IS NOT NULL AND v_mult > 0 THEN
        v_price := round(v_price * v_mult, 2);
      END IF;
    END IF;
  END IF;

  -- perPerson / per_person / per-person ignored until guest-count (#24 §2).

  RETURN v_price;
END;
$$;

COMMENT ON FUNCTION public.site_price_for_night(numeric, jsonb, date) IS
  'Nightly price from base + pricing_rules (weekend Fri/Sat, season MM-DD). '
  'per-person ignored until guest-count filter. Keep TS site-effective-price in sync.';

CREATE OR REPLACE FUNCTION public.site_stay_total_price(
  p_base numeric,
  p_rules jsonb,
  p_check_in date,
  p_check_out date
)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_base IS NULL OR p_base < 0
      OR p_check_in IS NULL OR p_check_out IS NULL
      OR p_check_out <= p_check_in
      THEN NULL
    ELSE (
      SELECT round(sum(public.site_price_for_night(p_base, p_rules, d::date)), 2)
      FROM generate_series(p_check_in, p_check_out - 1, interval '1 day') AS d
    )
  END;
$$;

COMMENT ON FUNCTION public.site_stay_total_price(numeric, jsonb, date, date) IS
  'Sum of site_price_for_night over half-open [check_in, check_out).';

CREATE OR REPLACE FUNCTION public.site_effective_nightly_price(
  p_base numeric,
  p_rules jsonb,
  p_check_in date DEFAULT NULL,
  p_check_out date DEFAULT NULL
)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_check_in IS NULL AND p_check_out IS NULL THEN
      CASE WHEN p_base IS NULL OR p_base < 0 THEN NULL ELSE round(p_base, 2) END
    WHEN p_check_in IS NULL OR p_check_out IS NULL OR p_check_out <= p_check_in
      THEN NULL
    ELSE round(
      public.site_stay_total_price(p_base, p_rules, p_check_in, p_check_out)
        / (p_check_out - p_check_in),
      2
    )
  END;
$$;

COMMENT ON FUNCTION public.site_effective_nightly_price(numeric, jsonb, date, date) IS
  'Average nightly for [check_in, check_out); base when both dates null. '
  'Used by search min price / max filter when stay dates are set (#24).';

REVOKE ALL ON FUNCTION public.site_price_for_night(numeric, jsonb, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.site_price_for_night(numeric, jsonb, date)
  TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.site_stay_total_price(numeric, jsonb, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.site_stay_total_price(numeric, jsonb, date, date)
  TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.site_effective_nightly_price(numeric, jsonb, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.site_effective_nightly_price(numeric, jsonb, date, date)
  TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Matching: dated searches use effective nightly; undated keep base
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.campground_matching_site_min_price(
  p_campground_id uuid,
  p_amps_filter smallint[],
  p_required_codes text[],
  p_driveway_filter text,
  p_min_rig numeric,
  p_stay_kind text,
  p_site_types text[] DEFAULT ARRAY[]::text[],
  p_max_price numeric DEFAULT NULL,
  p_check_in date DEFAULT NULL,
  p_check_out date DEFAULT NULL
)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT min(priced.effective)
  FROM public.sites AS s
  JOIN public.site_types AS st ON st.id = s.site_type_id
  CROSS JOIN LATERAL (
    SELECT public.site_effective_nightly_price(
      s.price_per_night_base,
      s.pricing_rules,
      p_check_in,
      p_check_out
    ) AS effective
  ) AS priced
  WHERE s.campground_id = p_campground_id
    AND priced.effective IS NOT NULL
    AND (
      cardinality(p_amps_filter) = 0
      OR (
        (0 = ANY (p_amps_filter) AND cardinality(s.electricity_amps) = 0)
        OR (
          s.electricity_amps
          && array_remove(p_amps_filter, 0::smallint)
        )
      )
    )
    AND (
      cardinality(p_required_codes) = 0
      OR (
        SELECT count(DISTINCT am.code)
        FROM public.site_amenities AS sa
        JOIN public.amenities AS am ON am.id = sa.amenity_id
        WHERE sa.site_id = s.id
          AND am.code = ANY (p_required_codes)
      ) = cardinality(p_required_codes)
    )
    AND (
      p_driveway_filter IS NULL
      OR s.driveway_type = p_driveway_filter
    )
    AND (
      p_min_rig IS NULL
      OR (
        s.max_rig_length IS NOT NULL
        AND s.max_rig_length >= p_min_rig
      )
    )
    AND (
      p_stay_kind IS NULL
      OR (
        p_stay_kind = 'lodging'
        AND st.is_lodging
      )
      OR (
        p_stay_kind = 'camping'
        AND NOT st.is_lodging
      )
    )
    AND (
      p_site_types IS NOT NULL
      AND (
        cardinality(p_site_types) = 0
        OR st.code = ANY (p_site_types)
      )
    )
    AND (
      p_max_price IS NULL
      OR priced.effective <= p_max_price
    )
    AND (
      p_check_in IS NULL
      OR p_check_out IS NULL
      OR (
        (p_check_out - p_check_in)
          >= GREATEST(coalesce(s.min_stay_nights, 1), 1)
        AND search_private.site_stay_is_free(s.id, p_check_in, p_check_out)
      )
    );
$$;

COMMENT ON FUNCTION public.campground_matching_site_min_price(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date
) IS
  'MIN effective nightly over matching sites. With check_in/check_out: average '
  'of site_price_for_night (weekend/season rules). Without dates: base only. '
  'Availability via search_private.site_stay_is_free + min_stay. SECURITY INVOKER.';

COMMENT ON COLUMN public.sites.price_per_night_base IS
  'Nightly base amount in parent campgrounds.currency. Guest search uses base '
  'when stay dates are unset; with check_in/check_out, maxPrice / sort / cards '
  'use site_effective_nightly_price (pricing_rules weekend/season). '
  'per-person rules deferred with guest-count filter (#24 §2).';

COMMENT ON COLUMN public.sites.pricing_rules IS
  'JSON object for dynamic pricing. Recognized: weekend {amount|multiplier} '
  '(Fri/Sat), season/seasons [{start,end,amount|multiplier}] MM-DD (may wrap). '
  'per-person keys reserved but ignored until guest-count search. '
  'Default {}. Must be a JSON object (CHECK sites_pricing_rules_object).';

-- ---------------------------------------------------------------------------
-- create_booking: charge stay total from the same helpers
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
  v_pricing_rules jsonb;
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
    c.active,
    ct.name,
    c.commission_value
  INTO
    v_price_per_night,
    v_pricing_rules,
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

  v_total := public.site_stay_total_price(
    v_price_per_night,
    coalesce(v_pricing_rules, '{}'::jsonb),
    p_check_in,
    p_check_out
  );
  IF v_total IS NULL THEN
    RAISE EXCEPTION 'create_booking: could not price stay'
      USING ERRCODE = 'P0001';
  END IF;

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
  'total_price = site_stay_total_price (base + weekend/season pricing_rules). '
  'per-person deferred with guest-count. Gates soft-deleted callers; locks site; '
  'releases overlapping expired holds (#84); refuses site_dates_blocked (U0004). '
  'Check-in floor = UTC today - 1. 22023 DETAIL: in_past|too_long|below_min_stay|'
  'invalid_dates|range|missing_user.';

COMMIT;

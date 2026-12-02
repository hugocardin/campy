-- #97 review: per-person SQL/TS parity, shared surcharge helper, guest_count
-- bounds helpers, guests not a site filter, bookings.guest_count + require
-- guests when per-person rules apply, clamp over-cap surcharge.
-- Keep lib/site-effective-price.ts + lib/guest-count.ts in sync.

BEGIN;

-- ---------------------------------------------------------------------------
-- Bounds (mirror GUEST_COUNT_MIN / GUEST_COUNT_MAX)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.guest_count_min()
RETURNS integer
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT 1;
$$;

CREATE OR REPLACE FUNCTION public.guest_count_max()
RETURNS integer
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT 20;
$$;

COMMENT ON FUNCTION public.guest_count_min() IS
  'Min party size for search/book guests. Keep in sync with GUEST_COUNT_MIN.';
COMMENT ON FUNCTION public.guest_count_max() IS
  'Max party size for search/book guests. Keep in sync with GUEST_COUNT_MAX.';

REVOKE ALL ON FUNCTION public.guest_count_min() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_count_min()
  TO anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.guest_count_max() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_count_max()
  TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Shared per-person surcharge (first *usable* alias; included clamped)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.site_per_person_surcharge(
  p_rules jsonb,
  p_guests integer
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_guests integer;
  v_key text;
  v_per jsonb;
  v_amount numeric;
  v_included_num numeric;
  v_included integer;
  v_extra integer;
  v_min integer := public.guest_count_min();
  v_max integer := public.guest_count_max();
BEGIN
  IF p_guests IS NULL OR p_guests < v_min OR p_guests > v_max THEN
    RETURN 0;
  END IF;
  v_guests := p_guests;

  IF p_rules IS NULL
     OR jsonb_typeof(p_rules) IS DISTINCT FROM 'object'
     OR p_rules = '{}'::jsonb THEN
    RETURN 0;
  END IF;

  -- First *usable* object among perPerson → per_person → per-person (TS parity).
  FOREACH v_key IN ARRAY ARRAY['perPerson', 'per_person', 'per-person']
  LOOP
    IF NOT (p_rules ? v_key) THEN
      CONTINUE;
    END IF;
    v_per := p_rules -> v_key;
    IF jsonb_typeof(v_per) IS DISTINCT FROM 'object' THEN
      CONTINUE;
    END IF;

    v_amount := NULL;
    BEGIN
      v_amount := NULLIF(v_per ->> 'amount', '')::numeric;
    EXCEPTION
      WHEN others THEN
        v_amount := NULL;
    END;
    IF v_amount IS NULL OR v_amount <= 0 THEN
      CONTINUE; -- unusable; try next alias
    END IF;

    v_included_num := NULL;
    BEGIN
      v_included_num := NULLIF(v_per ->> 'included', '')::numeric;
    EXCEPTION
      WHEN others THEN
        v_included_num := NULL;
    END;
    IF v_included_num IS NULL OR v_included_num < 0 THEN
      v_included := 0;
    ELSIF v_included_num > v_max THEN
      v_included := v_max;
    ELSE
      v_included := floor(v_included_num)::integer;
    END IF;

    v_extra := GREATEST(0, v_guests - v_included);
    IF v_extra = 0 THEN
      RETURN 0;
    END IF;
    RETURN round(v_extra * v_amount, 2);
  END LOOP;

  RETURN 0;
END;
$$;

COMMENT ON FUNCTION public.site_per_person_surcharge(jsonb, integer) IS
  'Extra nightly amount from perPerson/per_person/per-person when guests set. '
  'First usable alias; included clamped to [0, guest_count_max()]. 0 when N/A.';

REVOKE ALL ON FUNCTION public.site_per_person_surcharge(jsonb, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.site_per_person_surcharge(jsonb, integer)
  TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.site_pricing_rules_has_per_person(p_rules jsonb)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_key text;
  v_per jsonb;
  v_amount numeric;
BEGIN
  IF p_rules IS NULL
     OR jsonb_typeof(p_rules) IS DISTINCT FROM 'object' THEN
    RETURN false;
  END IF;
  FOREACH v_key IN ARRAY ARRAY['perPerson', 'per_person', 'per-person']
  LOOP
    IF NOT (p_rules ? v_key) THEN
      CONTINUE;
    END IF;
    v_per := p_rules -> v_key;
    IF jsonb_typeof(v_per) IS DISTINCT FROM 'object' THEN
      CONTINUE;
    END IF;
    BEGIN
      v_amount := NULLIF(v_per ->> 'amount', '')::numeric;
    EXCEPTION
      WHEN others THEN
        v_amount := NULL;
    END;
    IF v_amount IS NOT NULL AND v_amount > 0 THEN
      RETURN true;
    END IF;
  END LOOP;
  RETURN false;
END;
$$;

COMMENT ON FUNCTION public.site_pricing_rules_has_per_person(jsonb) IS
  'True when pricing_rules has a usable per-person amount (any alias).';

REVOKE ALL ON FUNCTION public.site_pricing_rules_has_per_person(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.site_pricing_rules_has_per_person(jsonb)
  TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- site_price_for_night: use shared surcharge; clamp over-cap (do not undercharge)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.site_price_for_night(
  p_base numeric,
  p_rules jsonb,
  p_night date,
  p_guests integer DEFAULT NULL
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
  v_seasons jsonb;
  v_item jsonb;
  v_start text;
  v_end text;
  v_start_md integer;
  v_end_md integer;
  v_amount numeric;
  v_mult numeric;
  v_candidate numeric;
  v_weekend jsonb;
  v_iso_dow integer;
  v_cap numeric := 100000;
  v_surcharge numeric;
BEGIN
  IF p_base IS NULL OR p_base < 0 OR p_night IS NULL THEN
    RETURN NULL;
  END IF;

  v_price := round(p_base, 2);

  IF p_rules IS NULL
     OR jsonb_typeof(p_rules) IS DISTINCT FROM 'object'
     OR p_rules = '{}'::jsonb THEN
    RETURN v_price;
  END IF;

  v_md := (EXTRACT(MONTH FROM p_night)::integer * 100)
    + EXTRACT(DAY FROM p_night)::integer;

  IF (p_rules ? 'seasons')
     AND jsonb_typeof(p_rules -> 'seasons') IS DISTINCT FROM 'null' THEN
    v_seasons := p_rules -> 'seasons';
  ELSE
    v_seasons := p_rules -> 'season';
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
          PERFORM to_date('2000-' || v_start, 'YYYY-MM-DD');
          PERFORM to_date('2000-' || v_end, 'YYYY-MM-DD');
        EXCEPTION
          WHEN others THEN
            CONTINUE;
        END;
        v_start_md := (substring(v_start from 1 for 2)::integer * 100)
          + substring(v_start from 4 for 2)::integer;
        v_end_md := (substring(v_end from 1 for 2)::integer * 100)
          + substring(v_end from 4 for 2)::integer;

        IF NOT (
          (v_md = 229 AND v_end_md = 228
            AND (
              (v_start_md <= v_end_md AND v_start_md <= 229)
              OR v_start_md > v_end_md
            ))
          OR (v_start_md <= v_end_md AND v_md BETWEEN v_start_md AND v_end_md)
          OR (v_start_md > v_end_md
              AND (v_md >= v_start_md OR v_md <= v_end_md))
        ) THEN
          CONTINUE;
        END IF;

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

        IF (v_amount IS NULL OR v_amount <= 0)
           AND (v_mult IS NULL OR v_mult <= 0) THEN
          CONTINUE;
        END IF;

        IF v_amount IS NOT NULL AND v_amount > 0 THEN
          v_candidate := round(v_amount, 2);
        ELSE
          v_candidate := round(v_price * v_mult, 2);
        END IF;

        IF v_candidate > 0 AND v_candidate <= v_cap THEN
          v_price := v_candidate;
          EXIT;
        END IF;
      END LOOP;
    END IF;
  END IF;

  v_weekend := p_rules -> 'weekend';
  IF v_weekend IS NOT NULL AND jsonb_typeof(v_weekend) = 'object' THEN
    v_iso_dow := EXTRACT(ISODOW FROM p_night)::integer;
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
        v_candidate := round(v_amount, 2);
      ELSIF v_mult IS NOT NULL AND v_mult > 0 THEN
        v_candidate := round(v_price * v_mult, 2);
      ELSE
        v_candidate := NULL;
      END IF;
      IF v_candidate IS NOT NULL
         AND v_candidate > 0
         AND v_candidate <= v_cap THEN
        v_price := v_candidate;
      END IF;
    END IF;
  END IF;

  v_surcharge := public.site_per_person_surcharge(p_rules, p_guests);
  IF v_surcharge > 0 THEN
    v_candidate := round(v_price + v_surcharge, 2);
    IF v_candidate > v_cap THEN
      v_candidate := v_cap;
    END IF;
    IF v_candidate > 0 THEN
      v_price := v_candidate;
    END IF;
  END IF;

  RETURN v_price;
END;
$$;

COMMENT ON FUNCTION public.site_price_for_night(numeric, jsonb, date, integer) IS
  'Nightly price from base + weekend/season + optional per-person surcharge. '
  'Per-person via site_per_person_surcharge; over-cap surcharge clamps to 100000. '
  'Keep TS site-effective-price in sync.';

-- ---------------------------------------------------------------------------
-- site_effective_nightly_price: undated uses shared surcharge (no duplicate)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.site_effective_nightly_price(
  p_base numeric,
  p_rules jsonb,
  p_check_in date DEFAULT NULL,
  p_check_out date DEFAULT NULL,
  p_guests integer DEFAULT NULL
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_price numeric;
  v_surcharge numeric;
  v_candidate numeric;
  v_cap numeric := 100000;
  v_nights integer;
  v_total numeric;
BEGIN
  IF p_base IS NULL OR p_base < 0 THEN
    RETURN NULL;
  END IF;

  IF p_check_in IS NULL AND p_check_out IS NULL THEN
    v_price := round(p_base, 2);
    v_surcharge := public.site_per_person_surcharge(p_rules, p_guests);
    IF v_surcharge > 0 THEN
      v_candidate := round(v_price + v_surcharge, 2);
      IF v_candidate > v_cap THEN
        v_candidate := v_cap;
      END IF;
      IF v_candidate > 0 THEN
        RETURN v_candidate;
      END IF;
    END IF;
    RETURN v_price;
  END IF;

  IF p_check_in IS NULL OR p_check_out IS NULL OR p_check_out <= p_check_in
     OR (p_check_out - p_check_in) > public.booking_max_nights() THEN
    RETURN NULL;
  END IF;

  IF p_rules IS NULL
     OR jsonb_typeof(p_rules) IS DISTINCT FROM 'object'
     OR p_rules = '{}'::jsonb THEN
    RETURN round(p_base, 2);
  END IF;

  v_nights := (p_check_out - p_check_in);
  v_total := public.site_stay_total_price(
    p_base, p_rules, p_check_in, p_check_out, p_guests
  );
  IF v_total IS NULL OR v_nights < 1 THEN
    RETURN NULL;
  END IF;
  RETURN round(v_total / v_nights, 2);
END;
$$;

COMMENT ON FUNCTION public.site_effective_nightly_price(numeric, jsonb, date, date, integer) IS
  'Average nightly for stay window; undated = base + site_per_person_surcharge.';

-- ---------------------------------------------------------------------------
-- Normalize: guests is pricing-only — do NOT fold into has_site_filters
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.normalize_campground_site_filter_params(
  require_amps smallint[],
  require_water boolean,
  require_sewer boolean,
  require_driveway_type text,
  min_rig_length numeric,
  stay_kind text,
  require_site_types text[] DEFAULT NULL::text[],
  max_price numeric DEFAULT NULL::numeric,
  check_in date DEFAULT NULL::date,
  check_out date DEFAULT NULL::date,
  guest_count integer DEFAULT NULL
)
RETURNS TABLE(
  amps_filter smallint[],
  required_codes text[],
  driveway_filter text,
  min_rig numeric,
  stay_kind_norm text,
  site_types_filter text[],
  max_price_norm numeric,
  check_in_norm date,
  check_out_norm date,
  guest_count_norm integer,
  has_site_filters boolean
)
LANGUAGE sql
STABLE
SET search_path TO ''
AS $$
  SELECT
    n.amps_filter,
    n.required_codes,
    n.driveway_filter,
    n.min_rig,
    n.stay_kind_norm,
    n.site_types_filter,
    n.max_price_norm,
    n.check_in_norm,
    n.check_out_norm,
    n.guest_count_norm,
    (
      cardinality(n.amps_filter) > 0
      OR cardinality(n.required_codes) > 0
      OR n.driveway_filter IS NOT NULL
      OR n.min_rig IS NOT NULL
      OR n.stay_kind_norm IS NOT NULL
      OR n.site_types_filter IS NULL
      OR cardinality(n.site_types_filter) > 0
      OR n.max_price_norm IS NOT NULL
      OR n.dates_requested
      -- guest_count_norm intentionally excluded: pricing-only, not a filter.
    ) AS has_site_filters
  FROM (
    SELECT
      CASE
        WHEN require_amps IS NULL THEN ARRAY[]::smallint[]
        ELSE coalesce(
          (
            SELECT array_agg(DISTINCT v ORDER BY v)
            FROM unnest(require_amps) AS v
            WHERE v = 0
               OR v = ANY (public.electricity_amp_values())
          ),
          ARRAY[]::smallint[]
        )
      END AS amps_filter,
      array_remove(
        ARRAY[
          CASE WHEN coalesce(require_water, false) THEN 'WATER' END,
          CASE WHEN coalesce(require_sewer, false) THEN 'SEWER' END
        ],
        NULL
      ) AS required_codes,
      CASE
        WHEN require_driveway_type IS NULL THEN NULL
        WHEN upper(btrim(require_driveway_type)) IN ('PULL_THROUGH', 'BACK_IN')
          THEN upper(btrim(require_driveway_type))
        ELSE NULL
      END AS driveway_filter,
      CASE
        WHEN min_rig_length IS NULL THEN NULL
        WHEN min_rig_length > 0 THEN min_rig_length
        ELSE NULL
      END AS min_rig,
      CASE
        WHEN stay_kind IS NULL THEN NULL
        WHEN lower(btrim(stay_kind)) IN ('camping', 'lodging')
          THEN lower(btrim(stay_kind))
        ELSE NULL
      END AS stay_kind_norm,
      CASE
        WHEN require_site_types IS NULL THEN ARRAY[]::text[]
        WHEN cardinality(require_site_types) = 0 THEN ARRAY[]::text[]
        WHEN cardinality(require_site_types) > 16 THEN ARRAY[]::text[]
        ELSE (
          SELECT array_agg(DISTINCT upper(btrim(c)) ORDER BY upper(btrim(c)))
          FROM unnest(require_site_types) AS c
          WHERE EXISTS (
            SELECT 1
            FROM public.site_types AS st
            WHERE st.code = upper(btrim(c))
              AND st.guest_filterable
          )
        )
      END AS site_types_filter,
      CASE
        WHEN max_price IS NULL THEN NULL
        WHEN max_price > 0 AND max_price <= 100000 THEN max_price
        ELSE NULL
      END AS max_price_norm,
      CASE
        WHEN check_in IS NULL AND check_out IS NULL THEN NULL
        WHEN d.dates_invalid THEN DATE '2000-01-01'
        ELSE check_in
      END AS check_in_norm,
      CASE
        WHEN check_in IS NULL AND check_out IS NULL THEN NULL
        WHEN d.dates_invalid THEN DATE '2000-01-01'
        ELSE check_out
      END AS check_out_norm,
      CASE
        WHEN guest_count IS NULL THEN NULL
        WHEN guest_count >= public.guest_count_min()
          AND guest_count <= public.guest_count_max()
          THEN guest_count
        ELSE NULL
      END AS guest_count_norm,
      (check_in IS NOT NULL OR check_out IS NOT NULL) AS dates_requested
    FROM (
      SELECT
        (check_in IS NOT NULL OR check_out IS NOT NULL)
        AND (
          check_in IS NULL
          OR check_out IS NULL
          OR check_out <= check_in
          OR (check_out - check_in) > public.booking_max_nights()
          OR check_in < ((timezone('utc', now()))::date - 1)
        ) AS dates_invalid
    ) AS d
  ) AS n;
$$;

COMMENT ON FUNCTION public.normalize_campground_site_filter_params(
  smallint[], boolean, boolean, text, numeric, text, text[], numeric, date, date, integer
) IS
  'Normalize guest site filters. guest_count (guest_count_min..max) is pricing-only '
  'and does not set has_site_filters (#97 review).';

-- ---------------------------------------------------------------------------
-- bookings.guest_count + create_booking require/store
-- ---------------------------------------------------------------------------

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS guest_count smallint;

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_guest_count_range;

ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_guest_count_range
  CHECK (
    guest_count IS NULL
    OR (
      guest_count >= 1
      AND guest_count <= 20
    )
  );

COMMENT ON COLUMN public.bookings.guest_count IS
  'Party size used for per-person pricing at create_booking (A23/#97). '
  'NULL when no per-person rules / not provided. Range 1..guest_count_max().';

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
  guest_count,
  created_at,
  updated_at
) ON TABLE public.bookings TO authenticated;

-- Recreate create_booking with guests_required + persist guest_count
CREATE OR REPLACE FUNCTION public.create_booking(
  p_site_id uuid,
  p_check_in date,
  p_check_out date,
  p_user_id uuid DEFAULT NULL::uuid,
  p_guests integer DEFAULT NULL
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
  v_guests integer;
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

  IF p_guests IS NOT NULL
     AND p_guests >= public.guest_count_min()
     AND p_guests <= public.guest_count_max() THEN
    v_guests := p_guests;
  ELSE
    v_guests := NULL;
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

  -- Booking: usable per-person rules require an explicit party size (#97).
  IF public.site_pricing_rules_has_per_person(
       coalesce(v_pricing_rules, '{}'::jsonb)
     )
     AND v_guests IS NULL THEN
    RAISE EXCEPTION 'create_booking: guests required for per-person pricing'
      USING ERRCODE = '22023',
            DETAIL = 'guests_required';
  END IF;

  v_total := public.site_stay_total_price(
    v_price_per_night,
    coalesce(v_pricing_rules, '{}'::jsonb),
    p_check_in,
    p_check_out,
    v_guests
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
    commission_amount,
    guest_count
  )
  VALUES (
    v_user,
    p_site_id,
    p_check_in,
    p_check_out,
    v_total,
    v_pending,
    v_commission,
    v_guests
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

COMMENT ON FUNCTION public.create_booking(uuid, date, date, uuid, integer) IS
  'D5/A23/#97: pending hold. total_price = site_stay_total_price; persists '
  'guest_count; requires p_guests when pricing_rules have usable per-person. '
  '22023 DETAIL includes guests_required.';

COMMIT;

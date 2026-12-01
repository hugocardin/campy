-- #95 review: TS/SQL parity, stay-window cap, leap day, rule bounds, filter-then-price.
-- Keep lib/site-effective-price.ts in sync.

BEGIN;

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
  v_cap numeric := 100000; -- GUEST_MAX_PRICE_CAP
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

  -- Prefer seasons when key present and not JSON null; else season.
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
          -- Leap-year probe so 02-29 is accepted.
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

        -- end 02-28 also covers Feb 29.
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

        -- Unusable match: skip and try next season (TS parity).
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
          EXIT; -- first usable matching season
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
      -- weekend.amount replaces season-adjusted price (documented intentional).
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

  RETURN v_price;
END;
$$;

COMMENT ON FUNCTION public.site_price_for_night(numeric, jsonb, date) IS
  'Nightly price from base + pricing_rules (weekend Fri/Sat, season MM-DD). '
  'Leap-year MM-DD; end 02-28 covers Feb 29; first usable season; '
  'weekend.amount replaces season price; results clamped to (0, 100000]. '
  'per-person ignored until guest-count. Keep TS site-effective-price in sync.';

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
      OR (p_check_out - p_check_in) > public.booking_max_nights()
      THEN NULL
    ELSE (
      SELECT round(sum(public.site_price_for_night(p_base, p_rules, d::date)), 2)
      FROM generate_series(p_check_in, p_check_out - 1, interval '1 day') AS d
    )
  END;
$$;

COMMENT ON FUNCTION public.site_stay_total_price(numeric, jsonb, date, date) IS
  'Sum of site_price_for_night over half-open [check_in, check_out). '
  'NULL when window invalid or longer than booking_max_nights() (anon DoS guard).';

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
      OR (p_check_out - p_check_in) > public.booking_max_nights()
      THEN NULL
    -- Empty rules → base (avg of base nights).
    WHEN p_rules IS NULL
      OR jsonb_typeof(p_rules) IS DISTINCT FROM 'object'
      OR p_rules = '{}'::jsonb
      THEN round(p_base, 2)
    ELSE round(
      public.site_stay_total_price(p_base, p_rules, p_check_in, p_check_out)
        / (p_check_out - p_check_in),
      2
    )
  END;
$$;

COMMENT ON FUNCTION public.site_effective_nightly_price(numeric, jsonb, date, date) IS
  'Average nightly for [check_in, check_out); base when both dates null or rules {}. '
  'NULL when window invalid/too long. Used by search when stay dates set (#24/#95).';

-- Filter attributes/availability first, then price (avoid pricing filtered-out sites).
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
  FROM (
    SELECT
      public.site_effective_nightly_price(
        s.price_per_night_base,
        s.pricing_rules,
        p_check_in,
        p_check_out
      ) AS effective
    FROM public.sites AS s
    JOIN public.site_types AS st ON st.id = s.site_type_id
    WHERE s.campground_id = p_campground_id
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
        p_check_in IS NULL
        OR p_check_out IS NULL
        OR (
          (p_check_out - p_check_in)
            >= GREATEST(coalesce(s.min_stay_nights, 1), 1)
          AND search_private.site_stay_is_free(s.id, p_check_in, p_check_out)
        )
      )
  ) AS priced
  WHERE priced.effective IS NOT NULL
    AND (
      p_max_price IS NULL
      OR priced.effective <= p_max_price
    );
$$;

COMMENT ON FUNCTION public.campground_matching_site_min_price(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date
) IS
  'MIN effective nightly over matching sites. Attribute/availability filters '
  'first, then price. Dated: weekend/season avg; undated: base. SECURITY INVOKER.';

COMMIT;

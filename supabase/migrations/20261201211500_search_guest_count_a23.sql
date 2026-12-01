-- A23: guest count filter + per-person pricing_rules (#24 §2).
-- Optional URL/RPC guest_count (1..20). When set, nightly price adds
-- max(0, guests - included) * amount after weekend/season (or on base when
-- undated). Omitted guests → ignore per-person (A22 behavior).
-- No site-capacity filter (no max_occupancy column). Keep TS
-- lib/site-effective-price.ts + lib/guest-count.ts in sync.

BEGIN;

-- ---------------------------------------------------------------------------
-- Pricing helpers (+ optional p_guests)
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.site_price_for_night(numeric, jsonb, date);
DROP FUNCTION IF EXISTS public.site_stay_total_price(numeric, jsonb, date, date);
DROP FUNCTION IF EXISTS public.site_effective_nightly_price(numeric, jsonb, date, date);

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
  v_cap numeric := 100000; -- GUEST_MAX_PRICE_CAP
  v_per jsonb;
  v_included integer;
  v_extra integer;
  v_guests integer;
BEGIN
  IF p_base IS NULL OR p_base < 0 OR p_night IS NULL THEN
    RETURN NULL;
  END IF;

  v_price := round(p_base, 2);

  -- Normalize guests: NULL / out of 1..20 → ignore per-person.
  IF p_guests IS NOT NULL
     AND p_guests >= 1
     AND p_guests <= 20 THEN
    v_guests := p_guests;
  ELSE
    v_guests := NULL;
  END IF;

  IF p_rules IS NULL
     OR jsonb_typeof(p_rules) IS DISTINCT FROM 'object'
     OR p_rules = '{}'::jsonb THEN
    RETURN v_price; -- empty rules: no per-person either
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

  -- Per-person after weekend/season. Prefer perPerson → per_person → per-person.
  IF v_guests IS NOT NULL THEN
    v_per := NULL;
    IF (p_rules ? 'perPerson')
       AND jsonb_typeof(p_rules -> 'perPerson') = 'object' THEN
      v_per := p_rules -> 'perPerson';
    ELSIF (p_rules ? 'per_person')
       AND jsonb_typeof(p_rules -> 'per_person') = 'object' THEN
      v_per := p_rules -> 'per_person';
    ELSIF (p_rules ? 'per-person')
       AND jsonb_typeof(p_rules -> 'per-person') = 'object' THEN
      v_per := p_rules -> 'per-person';
    END IF;

    IF v_per IS NOT NULL THEN
      v_amount := NULL;
      BEGIN
        v_amount := NULLIF(v_per ->> 'amount', '')::numeric;
      EXCEPTION
        WHEN others THEN
          v_amount := NULL;
      END;
      IF v_amount IS NOT NULL AND v_amount > 0 THEN
        BEGIN
          v_included := floor(NULLIF(v_per ->> 'included', '')::numeric)::integer;
        EXCEPTION
          WHEN others THEN
            v_included := NULL;
        END;
        IF v_included IS NULL OR v_included < 0 THEN
          v_included := 0;
        END IF;
        v_extra := GREATEST(0, v_guests - v_included);
        IF v_extra > 0 THEN
          v_candidate := round(v_price + (v_extra * v_amount), 2);
          IF v_candidate > 0 AND v_candidate <= v_cap THEN
            v_price := v_candidate;
          END IF;
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN v_price;
END;
$$;

COMMENT ON FUNCTION public.site_price_for_night(numeric, jsonb, date, integer) IS
  'Nightly price from base + pricing_rules (weekend Fri/Sat, season MM-DD, '
  'optional per-person when p_guests in 1..20). Leap-year MM-DD; end 02-28 '
  'covers Feb 29; first usable season; weekend.amount replaces season; '
  'perPerson → per_person → per-person {amount, included?} with included '
  'default 0. Results clamped to (0, 100000]. Keep TS site-effective-price '
  'in sync.';

CREATE OR REPLACE FUNCTION public.site_stay_total_price(
  p_base numeric,
  p_rules jsonb,
  p_check_in date,
  p_check_out date,
  p_guests integer DEFAULT NULL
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
      SELECT round(
        sum(public.site_price_for_night(p_base, p_rules, d::date, p_guests)),
        2
      )
      FROM generate_series(p_check_in, p_check_out - 1, interval '1 day') AS d
    )
  END;
$$;

COMMENT ON FUNCTION public.site_stay_total_price(numeric, jsonb, date, date, integer) IS
  'Sum of site_price_for_night over half-open [check_in, check_out). '
  'Optional p_guests for per-person. NULL when window invalid or longer than '
  'booking_max_nights() (anon DoS guard).';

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
  v_guests integer;
  v_per jsonb;
  v_amount numeric;
  v_included integer;
  v_extra integer;
  v_candidate numeric;
  v_cap numeric := 100000;
  v_nights integer;
  v_total numeric;
BEGIN
  IF p_base IS NULL OR p_base < 0 THEN
    RETURN NULL;
  END IF;

  IF p_guests IS NOT NULL AND p_guests >= 1 AND p_guests <= 20 THEN
    v_guests := p_guests;
  ELSE
    v_guests := NULL;
  END IF;

  -- Undated: base + optional per-person only (no weekend/season without a night).
  IF p_check_in IS NULL AND p_check_out IS NULL THEN
    v_price := round(p_base, 2);
    IF v_guests IS NULL
       OR p_rules IS NULL
       OR jsonb_typeof(p_rules) IS DISTINCT FROM 'object'
       OR p_rules = '{}'::jsonb THEN
      RETURN v_price;
    END IF;

    v_per := NULL;
    IF (p_rules ? 'perPerson')
       AND jsonb_typeof(p_rules -> 'perPerson') = 'object' THEN
      v_per := p_rules -> 'perPerson';
    ELSIF (p_rules ? 'per_person')
       AND jsonb_typeof(p_rules -> 'per_person') = 'object' THEN
      v_per := p_rules -> 'per_person';
    ELSIF (p_rules ? 'per-person')
       AND jsonb_typeof(p_rules -> 'per-person') = 'object' THEN
      v_per := p_rules -> 'per-person';
    END IF;

    IF v_per IS NULL THEN
      RETURN v_price;
    END IF;

    BEGIN
      v_amount := NULLIF(v_per ->> 'amount', '')::numeric;
    EXCEPTION
      WHEN others THEN
        v_amount := NULL;
    END;
    IF v_amount IS NULL OR v_amount <= 0 THEN
      RETURN v_price;
    END IF;

    BEGIN
      v_included := floor(NULLIF(v_per ->> 'included', '')::numeric)::integer;
    EXCEPTION
      WHEN others THEN
        v_included := NULL;
    END;
    IF v_included IS NULL OR v_included < 0 THEN
      v_included := 0;
    END IF;
    v_extra := GREATEST(0, v_guests - v_included);
    IF v_extra = 0 THEN
      RETURN v_price;
    END IF;
    v_candidate := round(v_price + (v_extra * v_amount), 2);
    IF v_candidate > 0 AND v_candidate <= v_cap THEN
      RETURN v_candidate;
    END IF;
    RETURN v_price;
  END IF;

  IF p_check_in IS NULL OR p_check_out IS NULL OR p_check_out <= p_check_in
     OR (p_check_out - p_check_in) > public.booking_max_nights() THEN
    RETURN NULL;
  END IF;

  -- Empty rules → base (avg of base nights); still apply per-person via stay total
  -- when guests set and rules have per-person — empty {} has none.
  IF p_rules IS NULL
     OR jsonb_typeof(p_rules) IS DISTINCT FROM 'object'
     OR p_rules = '{}'::jsonb THEN
    RETURN round(p_base, 2);
  END IF;

  v_nights := (p_check_out - p_check_in);
  v_total := public.site_stay_total_price(
    p_base, p_rules, p_check_in, p_check_out, v_guests
  );
  IF v_total IS NULL OR v_nights < 1 THEN
    RETURN NULL;
  END IF;
  RETURN round(v_total / v_nights, 2);
END;
$$;

COMMENT ON FUNCTION public.site_effective_nightly_price(numeric, jsonb, date, date, integer) IS
  'Average nightly for [check_in, check_out); base (+ optional per-person) when '
  'both dates null. NULL when base < 0 or window invalid/too long. Used by '
  'search maxPrice / sort / cards (#24/#95/#A23).';

REVOKE ALL ON FUNCTION public.site_price_for_night(numeric, jsonb, date, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.site_price_for_night(numeric, jsonb, date, integer)
  TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.site_stay_total_price(numeric, jsonb, date, date, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.site_stay_total_price(numeric, jsonb, date, date, integer)
  TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.site_effective_nightly_price(numeric, jsonb, date, date, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.site_effective_nightly_price(numeric, jsonb, date, date, integer)
  TO anon, authenticated, service_role;


-- ---------------------------------------------------------------------------
-- Matching (+ p_guests)
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.campground_has_matching_site(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date
);
DROP FUNCTION IF EXISTS public.campground_matching_site_min_price(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date
);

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
  p_check_out date DEFAULT NULL,
  p_guests integer DEFAULT NULL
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
        p_check_out,
        p_guests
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
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date, integer
) IS
  'MIN effective nightly over matching sites. Attribute/availability filters '
  'first, then price. Dated: weekend/season/per-person avg; undated: base '
  '(+ per-person when p_guests set). SECURITY INVOKER.';

CREATE OR REPLACE FUNCTION public.campground_has_matching_site(
  p_campground_id uuid,
  p_amps_filter smallint[],
  p_required_codes text[],
  p_driveway_filter text,
  p_min_rig numeric,
  p_stay_kind text,
  p_site_types text[] DEFAULT ARRAY[]::text[],
  p_max_price numeric DEFAULT NULL,
  p_check_in date DEFAULT NULL,
  p_check_out date DEFAULT NULL,
  p_guests integer DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT public.campground_matching_site_min_price(
    p_campground_id,
    p_amps_filter,
    p_required_codes,
    p_driveway_filter,
    p_min_rig,
    p_stay_kind,
    p_site_types,
    p_max_price,
    p_check_in,
    p_check_out,
    p_guests
  ) IS NOT NULL;
$$;

REVOKE ALL ON FUNCTION public.campground_matching_site_min_price(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date, integer
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.campground_matching_site_min_price(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date, integer
) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.campground_has_matching_site(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date, integer
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.campground_has_matching_site(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date, integer
) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Normalize (+ guest_count)
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.normalize_campground_site_filter_params(
  smallint[], boolean, boolean, text, numeric, text, text[], numeric, date, date
);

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
      OR n.guest_count_norm IS NOT NULL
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
        WHEN guest_count >= 1 AND guest_count <= 20 THEN guest_count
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
  'Normalize guest site filters (#24/#27/#40/#67/#78/#D8/#A23). Optional '
  'check_in/check_out + guest_count (1..20). Invalid dates → sentinel '
  'fail-closed; invalid guests → NULL (ignore per-person).';

REVOKE ALL ON FUNCTION public.normalize_campground_site_filter_params(
  smallint[], boolean, boolean, text, numeric, text, text[], numeric, date, date, integer
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.normalize_campground_site_filter_params(
  smallint[], boolean, boolean, text, numeric, text, text[], numeric, date, date, integer
) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Search RPCs (+ guest_count)
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.search_campgrounds(
  text, text[], smallint[], boolean, boolean, boolean, text, numeric, text, text[],
  numeric, text[], text, text, integer, date, date
);
CREATE OR REPLACE FUNCTION public.search_campgrounds(q text DEFAULT NULL::text, province_aliases text[] DEFAULT NULL::text[], require_amps smallint[] DEFAULT NULL::smallint[], require_water boolean DEFAULT false, require_sewer boolean DEFAULT false, require_dump_station boolean DEFAULT false, require_driveway_type text DEFAULT NULL::text, min_rig_length numeric DEFAULT NULL::numeric, stay_kind text DEFAULT NULL::text, require_site_types text[] DEFAULT NULL::text[], max_price numeric DEFAULT NULL::numeric, require_amenity_codes text[] DEFAULT NULL::text[], filter_currency text DEFAULT NULL::text, sort_key text DEFAULT 'name'::text, result_limit integer DEFAULT 200, check_in date DEFAULT NULL::date, check_out date DEFAULT NULL::date, guest_count integer DEFAULT NULL)
 RETURNS TABLE(id uuid, name text, description text, address text, city text, province text, country text, website text, phone text, latitude double precision, longitude double precision, min_price_per_night numeric, price_currency text, cover_photo text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $$
DECLARE
  v_sort text;
  v_limit integer;
BEGIN
  PERFORM public.campground_search_prepare();

  v_sort := CASE
    WHEN lower(btrim(coalesce(sort_key, 'name'))) IN (
      'name', 'name-desc', 'city', 'province', 'price', 'price-desc'
    ) THEN lower(btrim(sort_key))
    ELSE 'name'
  END;
  v_limit := least(greatest(coalesce(result_limit, 200), 1), 500);

  RETURN QUERY
  WITH params AS (
    SELECT
      nullif(left(btrim(coalesce(q, '')), 100), '') AS q_raw,
      nullif(
        replace(
          replace(
            replace(
              left(btrim(coalesce(q, '')), 100),
              chr(92),
              chr(92) || chr(92)
            ),
            '%',
            chr(92) || '%'
          ),
          '_',
          chr(92) || '_'
        ),
        ''
      ) AS q_pat,
      CASE
        WHEN province_aliases IS NULL THEN NULL
        WHEN cardinality(province_aliases) = 0 THEN ARRAY[]::text[]
        WHEN cardinality(province_aliases) > 32 THEN ARRAY[]::text[]
        ELSE coalesce(
          (
            SELECT array_agg(lower(btrim(a)))
            FROM unnest(province_aliases) AS a
            WHERE btrim(a) <> ''
              AND char_length(btrim(a)) <= 100
          ),
          ARRAY[]::text[]
        )
      END AS province_aliases_norm,
      n.amps_filter,
      n.required_codes,
      coalesce(require_dump_station, false) AS require_dump,
      public.normalize_guest_amenity_ids(require_amenity_codes) AS amenity_ids,
      n.driveway_filter,
      n.min_rig,
      n.stay_kind_norm,
      n.site_types_filter,
      n.max_price_norm,
      n.check_in_norm,
      n.check_out_norm,
      n.guest_count_norm,
      n.has_site_filters,
      (v_sort IN ('price', 'price-desc')) AS price_sort,
      -- Scope only when max_price is set (price sort alone must not hide parks).
      -- Missing → CAD; unknown → '' (matches no listing currency).
      CASE
        WHEN n.max_price_norm IS NULL THEN NULL
        WHEN public.normalize_listing_currency(search_campgrounds.filter_currency)
          IS NOT NULL
          THEN public.normalize_listing_currency(search_campgrounds.filter_currency)
        WHEN search_campgrounds.filter_currency IS NULL
          OR btrim(coalesce(search_campgrounds.filter_currency, '')) = ''
          THEN 'CAD'
        ELSE ''
      END AS price_currency_norm,
      -- Preferred currency for price-sort grouping only (not a filter): selected or CAD.
      coalesce(
        public.normalize_listing_currency(search_campgrounds.filter_currency),
        'CAD'
      ) AS sort_currency_pref
    FROM public.normalize_campground_site_filter_params(
      require_amps,
      require_water,
      require_sewer,
      require_driveway_type,
      min_rig_length,
      stay_kind,
      require_site_types,
      max_price,
      check_in,
      check_out,
      guest_count
    ) AS n
  ),
  base AS (
    SELECT
      c.id,
      c.name,
      c.description,
      c.address,
      c.city,
      c.province,
      c.country,
      c.currency,
      c.website,
      c.phone,
      c.cover_photo,
      CASE
        WHEN c.location IS NULL THEN NULL
        ELSE public.st_y(c.location::public.geometry)
      END AS latitude,
      CASE
        WHEN c.location IS NULL THEN NULL
        ELSE public.st_x(c.location::public.geometry)
      END AS longitude,
      p.amps_filter,
      p.required_codes,
      p.driveway_filter,
      p.min_rig,
      p.stay_kind_norm,
      p.site_types_filter,
      p.max_price_norm,
      p.check_in_norm,
      p.check_out_norm,
      p.guest_count_norm,
      p.has_site_filters,
      p.price_sort,
      p.sort_currency_pref
    FROM public.campgrounds AS c
    CROSS JOIN params AS p
    WHERE c.active = true
      AND public.campground_text_matches(c.name, c.city, c.province, p.q_pat, p.q_raw)
      AND (
        p.province_aliases_norm IS NULL
        OR lower(btrim(c.province)) = ANY (p.province_aliases_norm)
      )
      AND (
        p.price_currency_norm IS NULL
        OR c.currency = p.price_currency_norm
      )
      AND (
        NOT p.require_dump
        OR EXISTS (
          SELECT 1
          FROM public.campground_amenities AS ca
          JOIN public.amenities AS am ON am.id = ca.amenity_id
          WHERE ca.campground_id = c.id
            AND am.code = 'DUMP_STATION'
        )
      )
      AND (
        p.amenity_ids IS NOT NULL
        AND (
          cardinality(p.amenity_ids) = 0
          OR (
            SELECT count(*)::int
            FROM public.campground_amenities AS ca
            WHERE ca.campground_id = c.id
              AND ca.amenity_id = ANY (p.amenity_ids)
          ) = cardinality(p.amenity_ids)
        )
      )
  ),
  priced AS (
    SELECT
      b.*,
      CASE
        WHEN b.has_site_filters OR b.price_sort THEN
          public.campground_matching_site_min_price(
            b.id,
            b.amps_filter,
            b.required_codes,
            b.driveway_filter,
            b.min_rig,
            b.stay_kind_norm,
            b.site_types_filter,
            b.max_price_norm,
            b.check_in_norm,
            b.check_out_norm,
            b.guest_count_norm
          )
        ELSE NULL
      END AS min_price_early
    FROM base AS b
  ),
  filtered AS (
    SELECT *
    FROM priced AS pr
    WHERE NOT pr.has_site_filters
      OR pr.min_price_early IS NOT NULL
  ),
  limited AS (
    SELECT *
    FROM (
      SELECT
        f.*,
        row_number() OVER (
          ORDER BY
            -- Preferred currency first so LIMIT cannot starve other currencies (#51).
            CASE
              WHEN v_sort IN ('price', 'price-desc')
                THEN (f.currency IS DISTINCT FROM f.sort_currency_pref)::int
            END ASC,
            CASE WHEN v_sort = 'price' THEN f.min_price_early END ASC NULLS LAST,
            CASE WHEN v_sort = 'price-desc' THEN f.min_price_early END DESC NULLS LAST,
            CASE WHEN v_sort = 'city' THEN lower(coalesce(f.city, '')) END ASC NULLS LAST,
            CASE WHEN v_sort = 'province' THEN lower(coalesce(f.province, '')) END ASC NULLS LAST,
            CASE WHEN v_sort = 'name-desc' THEN lower(f.name) END DESC NULLS LAST,
            lower(f.name) ASC,
            f.id ASC
        ) AS sort_rank
      FROM filtered AS f
    ) AS ranked
    WHERE sort_rank <= v_limit
  )
  SELECT
    l.id,
    l.name,
    l.description,
    l.address,
    l.city,
    l.province,
    l.country,
    l.website,
    l.phone,
    l.latitude,
    l.longitude,
    coalesce(
      l.min_price_early,
      public.campground_matching_site_min_price(
        l.id,
        ARRAY[]::smallint[],
        ARRAY[]::text[],
        NULL,
        NULL,
        NULL,
        ARRAY[]::text[],
        NULL,
        NULL,
        NULL,
        l.guest_count_norm
      )
    ) AS min_price_per_night,
    l.currency AS price_currency,
    l.cover_photo
  FROM limited AS l
  ORDER BY l.sort_rank;
END;
$$;


COMMENT ON FUNCTION public.search_campgrounds(
  text, text[], smallint[], boolean, boolean, boolean, text, numeric, text, text[],
  numeric, text[], text, text, integer, date, date, integer
) IS
  'Guest campground search. Optional check_in/check_out (D8) + guest_count (A23) '
  'for availability and effective nightly (weekend/season/per-person).';

REVOKE ALL ON FUNCTION public.search_campgrounds(
  text, text[], smallint[], boolean, boolean, boolean, text, numeric, text, text[],
  numeric, text[], text, text, integer, date, date, integer
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_campgrounds(
  text, text[], smallint[], boolean, boolean, boolean, text, numeric, text, text[],
  numeric, text[], text, text, integer, date, date, integer
) TO anon, authenticated, service_role;

DROP FUNCTION IF EXISTS public.search_campgrounds_near(
  double precision, double precision, double precision, text, text[], smallint[],
  boolean, boolean, boolean, text, numeric, text, text[], numeric, text[], text,
  text, integer, date, date
);
CREATE OR REPLACE FUNCTION public.search_campgrounds_near(lat double precision, lng double precision, radius_m double precision, q text DEFAULT NULL::text, province_aliases text[] DEFAULT NULL::text[], require_amps smallint[] DEFAULT NULL::smallint[], require_water boolean DEFAULT false, require_sewer boolean DEFAULT false, require_dump_station boolean DEFAULT false, require_driveway_type text DEFAULT NULL::text, min_rig_length numeric DEFAULT NULL::numeric, stay_kind text DEFAULT NULL::text, require_site_types text[] DEFAULT NULL::text[], max_price numeric DEFAULT NULL::numeric, require_amenity_codes text[] DEFAULT NULL::text[], filter_currency text DEFAULT NULL::text, sort_key text DEFAULT 'distance'::text, result_limit integer DEFAULT 200, check_in date DEFAULT NULL::date, check_out date DEFAULT NULL::date, guest_count integer DEFAULT NULL)
 RETURNS TABLE(id uuid, name text, description text, address text, city text, province text, country text, website text, phone text, latitude double precision, longitude double precision, distance_m double precision, min_price_per_night numeric, price_currency text, cover_photo text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $$
DECLARE
  v_sort text;
  v_limit integer;
BEGIN
  PERFORM public.campground_search_prepare();

  v_sort := CASE
    WHEN lower(btrim(coalesce(sort_key, 'distance'))) IN (
      'distance', 'name', 'name-desc', 'city', 'province', 'price', 'price-desc'
    ) THEN lower(btrim(coalesce(sort_key, 'distance')))
    ELSE 'distance'
  END;
  v_limit := least(greatest(coalesce(result_limit, 200), 1), 500);

  RETURN QUERY
  WITH params AS (
    SELECT
      search_campgrounds_near.lat AS lat,
      search_campgrounds_near.lng AS lng,
      search_campgrounds_near.radius_m AS radius_raw,
      nullif(left(btrim(coalesce(search_campgrounds_near.q, '')), 100), '') AS q_raw,
      nullif(
        replace(
          replace(
            replace(
              left(btrim(coalesce(search_campgrounds_near.q, '')), 100),
              chr(92),
              chr(92) || chr(92)
            ),
            '%',
            chr(92) || '%'
          ),
          '_',
          chr(92) || '_'
        ),
        ''
      ) AS q_pat,
      CASE
        WHEN search_campgrounds_near.province_aliases IS NULL THEN NULL
        WHEN cardinality(search_campgrounds_near.province_aliases) = 0 THEN ARRAY[]::text[]
        WHEN cardinality(search_campgrounds_near.province_aliases) > 32 THEN ARRAY[]::text[]
        ELSE coalesce(
          (
            SELECT array_agg(lower(btrim(a)))
            FROM unnest(search_campgrounds_near.province_aliases) AS a
            WHERE btrim(a) <> ''
              AND char_length(btrim(a)) <= 100
          ),
          ARRAY[]::text[]
        )
      END AS province_aliases_norm,
      n.amps_filter,
      n.required_codes,
      coalesce(search_campgrounds_near.require_dump_station, false) AS require_dump,
      public.normalize_guest_amenity_ids(
        search_campgrounds_near.require_amenity_codes
      ) AS amenity_ids,
      n.driveway_filter,
      n.min_rig,
      n.stay_kind_norm,
      n.site_types_filter,
      n.max_price_norm,
      n.check_in_norm,
      n.check_out_norm,
      n.guest_count_norm,
      n.has_site_filters,
      (v_sort IN ('price', 'price-desc')) AS price_sort,
      CASE
        WHEN n.max_price_norm IS NULL THEN NULL
        WHEN public.normalize_listing_currency(search_campgrounds_near.filter_currency)
          IS NOT NULL
          THEN public.normalize_listing_currency(search_campgrounds_near.filter_currency)
        WHEN search_campgrounds_near.filter_currency IS NULL
          OR btrim(coalesce(search_campgrounds_near.filter_currency, '')) = ''
          THEN 'CAD'
        ELSE ''
      END AS price_currency_norm,
      coalesce(
        public.normalize_listing_currency(search_campgrounds_near.filter_currency),
        'CAD'
      ) AS sort_currency_pref
    FROM public.normalize_campground_site_filter_params(
      search_campgrounds_near.require_amps,
      search_campgrounds_near.require_water,
      search_campgrounds_near.require_sewer,
      search_campgrounds_near.require_driveway_type,
      search_campgrounds_near.min_rig_length,
      search_campgrounds_near.stay_kind,
      search_campgrounds_near.require_site_types,
      search_campgrounds_near.max_price,
      search_campgrounds_near.check_in,
      search_campgrounds_near.check_out
    ) AS n
  ),
  origin AS (
    SELECT
      public.ST_SetSRID(
        public.ST_MakePoint(p.lng, p.lat),
        4326
      )::public.geography AS geog,
      least(greatest(p.radius_raw, 0), 200000) AS radius_m,
      p.q_pat,
      p.q_raw,
      p.province_aliases_norm,
      p.amps_filter,
      p.required_codes,
      p.require_dump,
      p.amenity_ids,
      p.driveway_filter,
      p.min_rig,
      p.stay_kind_norm,
      p.site_types_filter,
      p.max_price_norm,
      p.check_in_norm,
      p.check_out_norm,
      p.guest_count_norm,
      p.has_site_filters,
      p.price_sort,
      p.price_currency_norm,
      p.sort_currency_pref
    FROM params AS p
    WHERE p.lat IS NOT NULL
      AND p.lng IS NOT NULL
      AND p.radius_raw IS NOT NULL
      AND p.lat NOT IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)
      AND p.lng NOT IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)
      AND p.radius_raw NOT IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)
      AND p.lat BETWEEN -90 AND 90
      AND p.lng BETWEEN -180 AND 180
      AND NOT (p.lat = 0 AND p.lng = 0)
  ),
  base AS (
    SELECT
      c.id,
      c.name,
      c.description,
      c.address,
      c.city,
      c.province,
      c.country,
      c.currency,
      c.website,
      c.phone,
      c.cover_photo,
      public.st_y(c.location::public.geometry) AS latitude,
      public.st_x(c.location::public.geometry) AS longitude,
      public.ST_Distance(c.location, o.geog) AS distance_m,
      o.amps_filter,
      o.required_codes,
      o.driveway_filter,
      o.min_rig,
      o.stay_kind_norm,
      o.site_types_filter,
      o.max_price_norm,
      o.check_in_norm,
      o.check_out_norm,
      o.has_site_filters,
      o.price_sort,
      o.sort_currency_pref
    FROM public.campgrounds AS c
    CROSS JOIN origin AS o
    WHERE c.active = true
      AND c.location IS NOT NULL
      AND public.ST_DWithin(c.location, o.geog, o.radius_m)
      AND public.campground_text_matches(c.name, c.city, c.province, o.q_pat, o.q_raw)
      AND (
        o.province_aliases_norm IS NULL
        OR lower(btrim(c.province)) = ANY (o.province_aliases_norm)
      )
      AND (
        o.price_currency_norm IS NULL
        OR c.currency = o.price_currency_norm
      )
      AND (
        NOT o.require_dump
        OR EXISTS (
          SELECT 1
          FROM public.campground_amenities AS ca
          JOIN public.amenities AS am ON am.id = ca.amenity_id
          WHERE ca.campground_id = c.id
            AND am.code = 'DUMP_STATION'
        )
      )
      AND (
        o.amenity_ids IS NOT NULL
        AND (
          cardinality(o.amenity_ids) = 0
          OR (
            SELECT count(*)::int
            FROM public.campground_amenities AS ca
            WHERE ca.campground_id = c.id
              AND ca.amenity_id = ANY (o.amenity_ids)
          ) = cardinality(o.amenity_ids)
        )
      )
  ),
  priced AS (
    SELECT
      b.*,
      CASE
        WHEN b.has_site_filters OR b.price_sort THEN
          public.campground_matching_site_min_price(
            b.id,
            b.amps_filter,
            b.required_codes,
            b.driveway_filter,
            b.min_rig,
            b.stay_kind_norm,
            b.site_types_filter,
            b.max_price_norm,
            b.check_in_norm,
            b.check_out_norm,
            b.guest_count_norm
          )
        ELSE NULL
      END AS min_price_early
    FROM base AS b
  ),
  filtered AS (
    SELECT *
    FROM priced AS pr
    WHERE NOT pr.has_site_filters
      OR pr.min_price_early IS NOT NULL
  ),
  limited AS (
    SELECT *
    FROM (
      SELECT
        f.*,
        row_number() OVER (
          ORDER BY
            CASE
              WHEN v_sort IN ('price', 'price-desc')
                THEN (f.currency IS DISTINCT FROM f.sort_currency_pref)::int
            END ASC,
            CASE WHEN v_sort = 'price' THEN f.min_price_early END ASC NULLS LAST,
            CASE WHEN v_sort = 'price-desc' THEN f.min_price_early END DESC NULLS LAST,
            CASE WHEN v_sort = 'city' THEN lower(coalesce(f.city, '')) END ASC NULLS LAST,
            CASE WHEN v_sort = 'province' THEN lower(coalesce(f.province, '')) END ASC NULLS LAST,
            CASE WHEN v_sort = 'name' THEN lower(f.name) END ASC NULLS LAST,
            CASE WHEN v_sort = 'name-desc' THEN lower(f.name) END DESC NULLS LAST,
            CASE WHEN v_sort = 'distance' THEN f.distance_m END ASC NULLS LAST,
            CASE WHEN v_sort <> 'distance' THEN f.distance_m END ASC NULLS LAST,
            lower(f.name) ASC,
            f.id ASC
        ) AS sort_rank
      FROM filtered AS f
    ) AS ranked
    WHERE sort_rank <= v_limit
  )
  SELECT
    l.id,
    l.name,
    l.description,
    l.address,
    l.city,
    l.province,
    l.country,
    l.website,
    l.phone,
    l.latitude,
    l.longitude,
    l.distance_m,
    coalesce(
      l.min_price_early,
      public.campground_matching_site_min_price(
        l.id,
        ARRAY[]::smallint[],
        ARRAY[]::text[],
        NULL,
        NULL,
        NULL,
        ARRAY[]::text[],
        NULL,
        NULL,
        NULL,
        l.guest_count_norm
      )
    ) AS min_price_per_night,
    l.currency AS price_currency,
    l.cover_photo
  FROM limited AS l
  ORDER BY l.sort_rank;
END;
$$;


COMMENT ON FUNCTION public.search_campgrounds_near(
  double precision, double precision, double precision, text, text[], smallint[],
  boolean, boolean, boolean, text, numeric, text, text[], numeric, text[], text,
  text, integer, date, date, integer
) IS
  'Guest campground near search. Optional check_in/check_out (D8) + guest_count (A23) '
  'for availability and effective nightly (weekend/season/per-person).';

REVOKE ALL ON FUNCTION public.search_campgrounds_near(
  double precision, double precision, double precision, text, text[], smallint[],
  boolean, boolean, boolean, text, numeric, text, text[], numeric, text[], text,
  text, integer, date, date, integer
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_campgrounds_near(
  double precision, double precision, double precision, text, text[], smallint[],
  boolean, boolean, boolean, text, numeric, text, text[], numeric, text[], text,
  text, integer, date, date, integer
) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- create_booking (+ p_guests)
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.create_booking(uuid, date, date, uuid);
CREATE OR REPLACE FUNCTION public.create_booking(p_site_id uuid, p_check_in date, p_check_out date, p_user_id uuid DEFAULT NULL::uuid, p_guests integer DEFAULT NULL)
 RETURNS TABLE(id uuid, user_id uuid, site_id uuid, check_in date, check_out date, nights integer, total_price numeric, status_id integer, status_name text, hold_expires_at timestamp with time zone, pending_since timestamp with time zone, created_at timestamp with time zone, updated_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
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
    p_check_out,
    CASE
      WHEN p_guests IS NOT NULL AND p_guests >= 1 AND p_guests <= 20
        THEN p_guests
      ELSE NULL
    END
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


COMMENT ON FUNCTION public.create_booking(uuid, date, date, uuid, integer) IS
  'D5/A23: create a pending booking hold. SECURITY DEFINER; price/status '
  'server-owned. total_price = site_stay_total_price (base + weekend/season + '
  'optional per-person when p_guests in 1..20). Gates soft-deleted callers; '
  'locks site; releases overlapping expired holds (#84); refuses '
  'site_dates_blocked (U0004). Check-in floor = UTC today - 1. 22023 DETAIL: '
  'in_past|too_long|below_min_stay|invalid_dates|range|missing_user.';

REVOKE ALL ON FUNCTION public.create_booking(uuid, date, date, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_booking(uuid, date, date, uuid, integer)
  TO authenticated, service_role;


COMMENT ON COLUMN public.sites.price_per_night_base IS
  'Nightly base amount in parent campgrounds.currency. Guest search uses base '
  '(+ optional per-person when guest_count set) when stay dates are unset; with '
  'check_in/check_out, maxPrice / sort / cards use site_effective_nightly_price '
  '(pricing_rules weekend/season/per-person).';

COMMENT ON COLUMN public.sites.pricing_rules IS
  'JSON object for dynamic pricing. Recognized: weekend {amount|multiplier} '
  '(Fri/Sat), season/seasons [{start,end,amount|multiplier}] MM-DD (may wrap), '
  'perPerson / per_person / per-person {amount, included?} when guest count set '
  '(included defaults to 0). Default {}. Must be a JSON object '
  '(CHECK sites_pricing_rules_object).';

COMMIT;

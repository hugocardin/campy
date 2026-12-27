-- Display currency switcher with daily cached exchange rates (#241).
-- Park listing prices, bookings, and checkout amounts stay in the campground
-- local currency. Conversion is guest-facing search/display only.
-- Leave issue 241 open. Apply after merge. Do not apply to shared Supabase
-- from this PR.

BEGIN;

-- ---------------------------------------------------------------------------
-- Daily cached FX rates (CAD / USD / MXN)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.currency_exchange_rates (
  base_currency text NOT NULL,
  quote_currency text NOT NULL,
  rate numeric NOT NULL,
  rate_date date NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL DEFAULT 'seed',
  CONSTRAINT currency_exchange_rates_pkey PRIMARY KEY (base_currency, quote_currency),
  CONSTRAINT currency_exchange_rates_base_chk
    CHECK (base_currency IN ('CAD', 'USD', 'MXN')),
  CONSTRAINT currency_exchange_rates_quote_chk
    CHECK (quote_currency IN ('CAD', 'USD', 'MXN')),
  CONSTRAINT currency_exchange_rates_rate_chk CHECK (rate > 0),
  CONSTRAINT currency_exchange_rates_source_chk
    CHECK (source IN ('seed', 'frankfurter', 'fallback'))
);

COMMENT ON TABLE public.currency_exchange_rates IS
  'Latest daily conversion rates between CAD, USD, and MXN (#241). '
  'Guest display only — listing prices and bookings stay in park currency.';

COMMENT ON COLUMN public.currency_exchange_rates.updated_at IS
  'When this pair was last written by the seed or the daily cron refresh.';

-- Seeded fallback rates from Frankfurter/ECB 2026-12-24 (USD base).
INSERT INTO public.currency_exchange_rates (
  base_currency, quote_currency, rate, rate_date, updated_at, source
) VALUES
  ('CAD', 'CAD', 1, DATE '2026-12-24', now(), 'seed'),
  ('USD', 'USD', 1, DATE '2026-12-24', now(), 'seed'),
  ('MXN', 'MXN', 1, DATE '2026-12-24', now(), 'seed'),
  ('USD', 'CAD', 1.4364, DATE '2026-12-24', now(), 'seed'),
  ('USD', 'MXN', 19.9364, DATE '2026-12-24', now(), 'seed'),
  ('CAD', 'USD', 0.696185, DATE '2026-12-24', now(), 'seed'),
  ('CAD', 'MXN', 13.879281, DATE '2026-12-24', now(), 'seed'),
  ('MXN', 'USD', 0.050160, DATE '2026-12-24', now(), 'seed'),
  ('MXN', 'CAD', 0.072049, DATE '2026-12-24', now(), 'seed')
ON CONFLICT (base_currency, quote_currency) DO NOTHING;

ALTER TABLE public.currency_exchange_rates ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS currency_exchange_rates_select_public
  ON public.currency_exchange_rates;
CREATE POLICY currency_exchange_rates_select_public
  ON public.currency_exchange_rates
  FOR SELECT
  TO anon, authenticated
  USING (true);

REVOKE ALL ON TABLE public.currency_exchange_rates FROM PUBLIC;
REVOKE ALL ON TABLE public.currency_exchange_rates FROM anon;
REVOKE ALL ON TABLE public.currency_exchange_rates FROM authenticated;
GRANT SELECT ON TABLE public.currency_exchange_rates TO anon, authenticated;
GRANT ALL ON TABLE public.currency_exchange_rates TO service_role;

CREATE OR REPLACE FUNCTION public.seed_currency_exchange_rate(
  p_from text,
  p_to text
)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_from IS NULL OR p_to IS NULL THEN NULL
    WHEN p_from = p_to THEN 1::numeric
    WHEN p_from = 'USD' AND p_to = 'CAD' THEN 1.4364
    WHEN p_from = 'USD' AND p_to = 'MXN' THEN 19.9364
    WHEN p_from = 'CAD' AND p_to = 'USD' THEN 0.696185
    WHEN p_from = 'CAD' AND p_to = 'MXN' THEN 13.879281
    WHEN p_from = 'MXN' AND p_to = 'USD' THEN 0.050160
    WHEN p_from = 'MXN' AND p_to = 'CAD' THEN 0.072049
    ELSE NULL
  END;
$$;

COMMENT ON FUNCTION public.seed_currency_exchange_rate(text, text) IS
  'Hardcoded CAD/USD/MXN fallback rates used when the cache table has no row (#241).';

CREATE OR REPLACE FUNCTION public.currency_exchange_rate(
  p_from text,
  p_to text
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_from text;
  v_to text;
  v_rate numeric;
BEGIN
  v_from := public.normalize_listing_currency(p_from);
  v_to := public.normalize_listing_currency(p_to);
  IF v_from IS NULL OR v_to IS NULL THEN
    RETURN NULL;
  END IF;
  IF v_from = v_to THEN
    RETURN 1;
  END IF;

  SELECT r.rate
  INTO v_rate
  FROM public.currency_exchange_rates AS r
  WHERE r.base_currency = v_from
    AND r.quote_currency = v_to;

  IF v_rate IS NOT NULL AND v_rate > 0 THEN
    RETURN v_rate;
  END IF;

  RETURN public.seed_currency_exchange_rate(v_from, v_to);
END;
$$;

COMMENT ON FUNCTION public.currency_exchange_rate(text, text) IS
  'Latest cached rate from p_from to p_to. Missing rows fall back to seeded rates (#241).';

CREATE OR REPLACE FUNCTION public.convert_currency_amount(
  p_amount numeric,
  p_from text,
  p_to text
)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_amount IS NULL THEN NULL
    WHEN public.normalize_listing_currency(p_from)
      IS NOT DISTINCT FROM public.normalize_listing_currency(p_to)
      THEN p_amount
    ELSE p_amount * public.currency_exchange_rate(p_from, p_to)
  END;
$$;

COMMENT ON FUNCTION public.convert_currency_amount(numeric, text, text) IS
  'Convert a listing amount into another CAD/USD/MXN currency using cached rates (#241).';

REVOKE ALL ON FUNCTION public.seed_currency_exchange_rate(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.currency_exchange_rate(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.convert_currency_amount(numeric, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.seed_currency_exchange_rate(text, text)
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.currency_exchange_rate(text, text)
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.convert_currency_amount(numeric, text, text)
  TO anon, authenticated, service_role;

COMMENT ON COLUMN public.campgrounds.currency IS
  'ISO 4217 listing currency for sites.price_per_night_base (CAD/USD/MXN). '
  'Guest search converts maxPrice and price sort into the display currency; '
  'stored park prices stay in this listing currency (#241).';

-- ---------------------------------------------------------------------------
-- profiles.preferred_currency
-- ---------------------------------------------------------------------------

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS preferred_currency text;

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_preferred_currency_chk;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_preferred_currency_chk
  CHECK (
    preferred_currency IS NULL
    OR preferred_currency IN ('CAD', 'USD', 'MXN')
  );

COMMENT ON COLUMN public.profiles.preferred_currency IS
  'Guest display currency CAD/USD/MXN. NULL until the header switcher or sign-up seed sets it (#241).';

SELECT private.grant_profiles_authenticated_update_allowlist(
  ARRAY[
    'full_name',
    'default_rig_length',
    'preferred_rig_unit',
    'preferred_site_type_id',
    'email_booking_updates',
    'email_on_new_message',
    'preferred_currency'
  ]
);


-- Nightly search RPCs: compare and sort in display currency.
CREATE OR REPLACE FUNCTION public.search_campgrounds(q text DEFAULT NULL::text, province_aliases text[] DEFAULT NULL::text[], require_amps smallint[] DEFAULT NULL::smallint[], require_water boolean DEFAULT false, require_sewer boolean DEFAULT false, require_dump_station boolean DEFAULT false, require_driveway_type text DEFAULT NULL::text, min_rig_length numeric DEFAULT NULL::numeric, stay_kind text DEFAULT NULL::text, require_site_types text[] DEFAULT NULL::text[], max_price numeric DEFAULT NULL::numeric, require_amenity_codes text[] DEFAULT NULL::text[], filter_currency text DEFAULT NULL::text, sort_key text DEFAULT 'name'::text, result_limit integer DEFAULT 200, check_in date DEFAULT NULL::date, check_out date DEFAULT NULL::date, guest_count integer DEFAULT NULL::integer, p_adults integer DEFAULT NULL::integer, p_child_ages smallint[] DEFAULT NULL::smallint[], p_pets integer DEFAULT NULL::integer, filter_country text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, name text, description text, address text, city text, province text, country text, website text, phone text, latitude double precision, longitude double precision, min_price_per_night numeric, price_currency text, cover_photo text, average_rating numeric, review_count integer)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $$
DECLARE
  v_sort text;
  v_limit integer;
  v_party_ok boolean;
  v_party_set boolean;
  v_adults integer;
  v_child_ages smallint[];
  v_guest_total integer;
  v_pets integer;
BEGIN
  PERFORM public.campground_search_prepare();

  SELECT p.ok, p.party_set, p.adults, p.child_ages, p.guest_total
  INTO v_party_ok, v_party_set, v_adults, v_child_ages, v_guest_total
  FROM public.normalize_stay_party(guest_count, p_adults, p_child_ages) AS p;
  -- Invalid party fails closed (same as out-of-range guest_count): ignore it.
  IF v_party_ok IS NOT TRUE THEN
    v_party_set := false;
    v_adults := NULL;
    v_child_ages := NULL;
    v_guest_total := NULL;
  END IF;

  -- Omitted, zero, or out-of-range pets keep today's search (no pet filter or fee).
  v_pets := public.normalize_pet_count(p_pets);

  v_sort := CASE
    WHEN lower(btrim(coalesce(sort_key, 'name'))) IN (
      'name', 'name-desc', 'city', 'province', 'price', 'price-desc', 'rating'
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
      (n.has_site_filters OR v_party_set OR v_pets > 0) AS has_site_filters,
      (v_sort IN ('price', 'price-desc')) AS price_sort,
      -- Display currency for max-price comparison and price sort (#241).
      coalesce(
        public.normalize_listing_currency(search_campgrounds.filter_currency),
        'CAD'
      ) AS display_currency_norm,
      CASE
        WHEN search_campgrounds.filter_country IS NULL
          OR btrim(coalesce(search_campgrounds.filter_country, '')) = ''
          THEN NULL
        WHEN public.normalize_listing_country(search_campgrounds.filter_country)
          IS NOT NULL
          THEN public.normalize_listing_country(search_campgrounds.filter_country)
        ELSE ''
      END AS country_norm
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
      v_guest_total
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
      p.display_currency_norm
    FROM public.campgrounds AS c
    CROSS JOIN params AS p
    WHERE c.active = true
      AND (
        p.q_pat IS NULL
        OR public.immutable_unaccent(c.name)
             ILIKE '%' || public.immutable_unaccent(p.q_pat) || '%' ESCAPE '\'
        OR (
          c.city IS NOT NULL
          AND public.immutable_unaccent(c.city)
               ILIKE '%' || public.immutable_unaccent(p.q_pat) || '%' ESCAPE '\'
        )
        OR (
          c.province IS NOT NULL
          AND public.immutable_unaccent(c.province)
               ILIKE '%' || public.immutable_unaccent(p.q_pat) || '%' ESCAPE '\'
        )
        OR (
          p.q_raw IS NOT NULL
          AND char_length(p.q_raw) >= 4
          AND (
            public.immutable_unaccent(p.q_raw)
              OPERATOR(extensions.<%) public.immutable_unaccent(c.name)
            OR (
              c.city IS NOT NULL
              AND public.immutable_unaccent(p.q_raw)
                OPERATOR(extensions.<%) public.immutable_unaccent(c.city)
            )
          )
        )
      )
      AND (
        p.province_aliases_norm IS NULL
        OR lower(btrim(c.province)) = ANY (p.province_aliases_norm)
      )
      AND (
        p.country_norm IS NULL
        OR c.country = p.country_norm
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
            public.convert_currency_amount(
              b.max_price_norm,
              b.display_currency_norm,
              b.currency
            ),
            b.check_in_norm,
            b.check_out_norm,
            b.guest_count_norm,
            CASE WHEN v_party_set THEN v_adults ELSE NULL END,
            CASE WHEN v_party_set THEN v_child_ages ELSE NULL END,
            CASE WHEN v_pets > 0 THEN v_pets ELSE NULL END
          )
        ELSE NULL
      END AS min_price_early
    FROM base AS b
  ),
  rating_stats AS (
    -- Early join only for sort_key=rating (ORDER BY). Card OUT columns come from
    -- LATERAL on the limited set when not sorting by rating (perf follow-up).
    SELECT
      rs.campground_id,
      rs.average_rating,
      rs.review_count
    FROM public.v_campground_review_stats AS rs
    WHERE v_sort = 'rating'
  ),
  filtered AS (
    SELECT
      pr.*,
      s.average_rating,
      s.review_count
    FROM priced AS pr
    LEFT JOIN rating_stats AS s
      ON s.campground_id = pr.id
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
            CASE WHEN v_sort = 'price' THEN public.convert_currency_amount(
              f.min_price_early, f.currency, f.display_currency_norm
            ) END ASC NULLS LAST,
            CASE WHEN v_sort = 'price-desc' THEN public.convert_currency_amount(
              f.min_price_early, f.currency, f.display_currency_norm
            ) END DESC NULLS LAST,
            -- A26: plain average intentional MVP; review_count secondary only (no Bayesian).
            CASE WHEN v_sort = 'rating' THEN f.average_rating END DESC NULLS LAST,
            CASE WHEN v_sort = 'rating' THEN f.review_count END DESC NULLS LAST,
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
        l.guest_count_norm,
        CASE WHEN v_party_set THEN v_adults ELSE NULL END,
        CASE WHEN v_party_set THEN v_child_ages ELSE NULL END,
        CASE WHEN v_pets > 0 THEN v_pets ELSE NULL END
      )
    ) AS min_price_per_night,
    l.currency AS price_currency,
    l.cover_photo,
    CASE
      WHEN v_sort = 'rating' THEN l.average_rating
      ELSE card.average_rating
    END AS average_rating,
    CASE
      WHEN v_sort = 'rating' THEN coalesce(l.review_count, 0)
      ELSE coalesce(card.review_count, 0)
    END AS review_count
  FROM limited AS l
  LEFT JOIN LATERAL (
    SELECT
      count(*)::integer AS review_count,
      round(avg(r.rating)::numeric, 2) AS average_rating
    FROM public.campground_reviews AS r
    WHERE v_sort <> 'rating'
      AND r.campground_id = l.id
      AND r.hidden_at IS NULL
      AND r.booking_confirmed
  ) AS card ON true
  ORDER BY l.sort_rank;
END;
$$;
CREATE OR REPLACE FUNCTION public.search_campgrounds_near(lat double precision, lng double precision, radius_m double precision, q text DEFAULT NULL::text, province_aliases text[] DEFAULT NULL::text[], require_amps smallint[] DEFAULT NULL::smallint[], require_water boolean DEFAULT false, require_sewer boolean DEFAULT false, require_dump_station boolean DEFAULT false, require_driveway_type text DEFAULT NULL::text, min_rig_length numeric DEFAULT NULL::numeric, stay_kind text DEFAULT NULL::text, require_site_types text[] DEFAULT NULL::text[], max_price numeric DEFAULT NULL::numeric, require_amenity_codes text[] DEFAULT NULL::text[], filter_currency text DEFAULT NULL::text, sort_key text DEFAULT 'distance'::text, result_limit integer DEFAULT 200, check_in date DEFAULT NULL::date, check_out date DEFAULT NULL::date, guest_count integer DEFAULT NULL::integer, p_adults integer DEFAULT NULL::integer, p_child_ages smallint[] DEFAULT NULL::smallint[], p_pets integer DEFAULT NULL::integer, filter_country text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, name text, description text, address text, city text, province text, country text, website text, phone text, latitude double precision, longitude double precision, distance_m double precision, min_price_per_night numeric, price_currency text, cover_photo text, average_rating numeric, review_count integer)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $$
DECLARE
  v_sort text;
  v_limit integer;
  v_party_ok boolean;
  v_party_set boolean;
  v_adults integer;
  v_child_ages smallint[];
  v_guest_total integer;
  v_pets integer;
BEGIN
  PERFORM public.campground_search_prepare();

  SELECT p.ok, p.party_set, p.adults, p.child_ages, p.guest_total
  INTO v_party_ok, v_party_set, v_adults, v_child_ages, v_guest_total
  FROM public.normalize_stay_party(search_campgrounds_near.guest_count, p_adults, p_child_ages) AS p;
  -- Invalid party fails closed (same as out-of-range guest_count): ignore it.
  IF v_party_ok IS NOT TRUE THEN
    v_party_set := false;
    v_adults := NULL;
    v_child_ages := NULL;
    v_guest_total := NULL;
  END IF;

  -- Omitted, zero, or out-of-range pets keep today's search (no pet filter or fee).
  v_pets := public.normalize_pet_count(p_pets);

  v_sort := CASE
    WHEN lower(btrim(coalesce(sort_key, 'distance'))) IN (
      'distance', 'name', 'name-desc', 'city', 'province', 'price', 'price-desc', 'rating'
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
      (n.has_site_filters OR v_party_set OR v_pets > 0) AS has_site_filters,
      (v_sort IN ('price', 'price-desc')) AS price_sort,
      coalesce(
        public.normalize_listing_currency(search_campgrounds_near.filter_currency),
        'CAD'
      ) AS display_currency_norm,
      CASE
        WHEN search_campgrounds_near.filter_country IS NULL
          OR btrim(coalesce(search_campgrounds_near.filter_country, '')) = ''
          THEN NULL
        WHEN public.normalize_listing_country(search_campgrounds_near.filter_country)
          IS NOT NULL
          THEN public.normalize_listing_country(search_campgrounds_near.filter_country)
        ELSE ''
      END AS country_norm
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
      search_campgrounds_near.check_out,
      v_guest_total
    ) AS n
  ),
  origin AS (
    SELECT
      public.ST_SetSRID(
        public.ST_MakePoint(p.lng, p.lat),
        4326
      )::public.geography AS geog,
      least(greatest(p.radius_raw, 0), 1000000) AS radius_m,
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
      p.display_currency_norm,
      p.country_norm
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
      o.guest_count_norm,
      o.has_site_filters,
      o.price_sort,
      o.display_currency_norm
    FROM public.campgrounds AS c
    CROSS JOIN origin AS o
    WHERE c.active = true
      AND c.location IS NOT NULL
      AND public.ST_DWithin(c.location, o.geog, o.radius_m)
      AND (
        o.q_pat IS NULL
        OR public.immutable_unaccent(c.name)
             ILIKE '%' || public.immutable_unaccent(o.q_pat) || '%' ESCAPE '\'
        OR (
          c.city IS NOT NULL
          AND public.immutable_unaccent(c.city)
               ILIKE '%' || public.immutable_unaccent(o.q_pat) || '%' ESCAPE '\'
        )
        OR (
          c.province IS NOT NULL
          AND public.immutable_unaccent(c.province)
               ILIKE '%' || public.immutable_unaccent(o.q_pat) || '%' ESCAPE '\'
        )
        OR (
          o.q_raw IS NOT NULL
          AND char_length(o.q_raw) >= 4
          AND (
            public.immutable_unaccent(o.q_raw)
              OPERATOR(extensions.<%) public.immutable_unaccent(c.name)
            OR (
              c.city IS NOT NULL
              AND public.immutable_unaccent(o.q_raw)
                OPERATOR(extensions.<%) public.immutable_unaccent(c.city)
            )
          )
        )
      )
      AND (
        o.province_aliases_norm IS NULL
        OR lower(btrim(c.province)) = ANY (o.province_aliases_norm)
      )
      AND (
        o.country_norm IS NULL
        OR c.country = o.country_norm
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
            public.convert_currency_amount(
              b.max_price_norm,
              b.display_currency_norm,
              b.currency
            ),
            b.check_in_norm,
            b.check_out_norm,
            b.guest_count_norm,
            CASE WHEN v_party_set THEN v_adults ELSE NULL END,
            CASE WHEN v_party_set THEN v_child_ages ELSE NULL END,
            CASE WHEN v_pets > 0 THEN v_pets ELSE NULL END
          )
        ELSE NULL
      END AS min_price_early
    FROM base AS b
  ),
  rating_stats AS (
    -- Early join only for sort_key=rating (ORDER BY). Card OUT columns come from
    -- LATERAL on the limited set when not sorting by rating (perf follow-up).
    SELECT
      rs.campground_id,
      rs.average_rating,
      rs.review_count
    FROM public.v_campground_review_stats AS rs
    WHERE v_sort = 'rating'
  ),
  filtered AS (
    SELECT
      pr.*,
      s.average_rating,
      s.review_count
    FROM priced AS pr
    LEFT JOIN rating_stats AS s
      ON s.campground_id = pr.id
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
            CASE WHEN v_sort = 'price' THEN public.convert_currency_amount(
              f.min_price_early, f.currency, f.display_currency_norm
            ) END ASC NULLS LAST,
            CASE WHEN v_sort = 'price-desc' THEN public.convert_currency_amount(
              f.min_price_early, f.currency, f.display_currency_norm
            ) END DESC NULLS LAST,
            -- A26: plain average intentional MVP; review_count secondary only (no Bayesian).
            CASE WHEN v_sort = 'rating' THEN f.average_rating END DESC NULLS LAST,
            CASE WHEN v_sort = 'rating' THEN f.review_count END DESC NULLS LAST,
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
        l.guest_count_norm,
        CASE WHEN v_party_set THEN v_adults ELSE NULL END,
        CASE WHEN v_party_set THEN v_child_ages ELSE NULL END,
        CASE WHEN v_pets > 0 THEN v_pets ELSE NULL END
      )
    ) AS min_price_per_night,
    l.currency AS price_currency,
    l.cover_photo,
    CASE
      WHEN v_sort = 'rating' THEN l.average_rating
      ELSE card.average_rating
    END AS average_rating,
    CASE
      WHEN v_sort = 'rating' THEN coalesce(l.review_count, 0)
      ELSE coalesce(card.review_count, 0)
    END AS review_count
  FROM limited AS l
  LEFT JOIN LATERAL (
    SELECT
      count(*)::integer AS review_count,
      round(avg(r.rating)::numeric, 2) AS average_rating
    FROM public.campground_reviews AS r
    WHERE v_sort <> 'rating'
      AND r.campground_id = l.id
      AND r.hidden_at IS NULL
      AND r.booking_confirmed
  ) AS card ON true
  ORDER BY l.sort_rank;
END;
$$;

-- Seasonal search RPCs: same display-currency comparison.
CREATE OR REPLACE FUNCTION public.search_seasonal_campgrounds(
  q text DEFAULT NULL,
  province_aliases text[] DEFAULT NULL,
  require_amps smallint[] DEFAULT NULL,
  require_water boolean DEFAULT false,
  require_sewer boolean DEFAULT false,
  require_dump_station boolean DEFAULT false,
  require_driveway_type text DEFAULT NULL,
  min_rig_length numeric DEFAULT NULL,
  stay_kind text DEFAULT NULL,
  require_site_types text[] DEFAULT NULL,
  max_price numeric DEFAULT NULL,
  require_amenity_codes text[] DEFAULT NULL,
  filter_currency text DEFAULT NULL,
  sort_key text DEFAULT 'name',
  result_limit integer DEFAULT 200,
  guest_count integer DEFAULT NULL,
  p_adults integer DEFAULT NULL,
  p_child_ages smallint[] DEFAULT NULL,
  p_pets integer DEFAULT NULL,
  filter_country text DEFAULT NULL,
  p_lat double precision DEFAULT NULL,
  p_lng double precision DEFAULT NULL,
  p_radius_m double precision DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  name text,
  description text,
  address text,
  city text,
  province text,
  country text,
  website text,
  phone text,
  latitude double precision,
  longitude double precision,
  min_price_per_night numeric,
  price_currency text,
  cover_photo text,
  average_rating numeric,
  review_count integer,
  season_id uuid,
  season_name text,
  season_start date,
  season_end date,
  seasonal_rate numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_sort text;
  v_limit integer;
  v_party_ok boolean;
  v_party_set boolean;
  v_adults integer;
  v_child_ages smallint[];
  v_guest_total integer;
  v_pets integer;
  v_geog public.geography;
  v_radius double precision;
  v_geo boolean;
BEGIN
  PERFORM public.campground_search_prepare();

  v_geo := p_lat IS NOT NULL AND p_lng IS NOT NULL AND p_radius_m IS NOT NULL
    AND p_lat NOT IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)
    AND p_lng NOT IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)
    AND p_radius_m NOT IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)
    AND p_lat >= -90 AND p_lat <= 90
    AND p_lng >= -180 AND p_lng <= 180
    AND NOT (p_lat = 0 AND p_lng = 0);
  IF v_geo THEN
    v_geog := public.ST_SetSRID(public.ST_MakePoint(p_lng, p_lat), 4326)::public.geography;
    v_radius := least(greatest(p_radius_m, 0), 1000000);
  END IF;

  SELECT p.ok, p.party_set, p.adults, p.child_ages, p.guest_total
  INTO v_party_ok, v_party_set, v_adults, v_child_ages, v_guest_total
  FROM public.normalize_stay_party(guest_count, p_adults, p_child_ages) AS p;
  IF v_party_ok IS NOT TRUE THEN
    v_guest_total := NULL;
  END IF;
  v_pets := public.normalize_pet_count(p_pets);

  v_sort := CASE
    WHEN lower(btrim(coalesce(sort_key, 'name'))) IN (
      'name', 'name-desc', 'city', 'province', 'price', 'price-desc', 'rating'
    ) THEN lower(btrim(sort_key))
    ELSE 'name'
  END;
  v_limit := least(greatest(coalesce(result_limit, 200), 1), 500);

  RETURN QUERY
  WITH params AS (
    SELECT
      nullif(left(btrim(coalesce(search_seasonal_campgrounds.q, '')), 100), '') AS q_raw,
      nullif(
        replace(replace(replace(
          left(btrim(coalesce(search_seasonal_campgrounds.q, '')), 100),
          chr(92), chr(92) || chr(92)), '%', chr(92) || '%'), '_', chr(92) || '_'),
        ''
      ) AS q_pat,
      CASE
        WHEN search_seasonal_campgrounds.province_aliases IS NULL THEN NULL
        WHEN cardinality(search_seasonal_campgrounds.province_aliases) = 0 THEN ARRAY[]::text[]
        WHEN cardinality(search_seasonal_campgrounds.province_aliases) > 32 THEN ARRAY[]::text[]
        ELSE (
          SELECT coalesce(array_agg(lower(btrim(a))), ARRAY[]::text[])
          FROM unnest(search_seasonal_campgrounds.province_aliases) AS a
          WHERE nullif(btrim(a), '') IS NOT NULL
        )
      END AS province_aliases_norm,
      n.amps_filter,
      n.required_codes,
      coalesce(search_seasonal_campgrounds.require_dump_station, false) AS require_dump,
      public.normalize_guest_amenity_ids(search_seasonal_campgrounds.require_amenity_codes) AS amenity_ids,
      n.driveway_filter,
      n.min_rig,
      n.stay_kind_norm,
      n.site_types_filter,
      n.max_price_norm,
      coalesce(
        public.normalize_listing_currency(search_seasonal_campgrounds.filter_currency),
        'CAD'
      ) AS display_currency_norm,
      CASE
        WHEN search_seasonal_campgrounds.filter_country IS NULL
          OR btrim(search_seasonal_campgrounds.filter_country) = '' THEN NULL
        WHEN public.normalize_listing_country(search_seasonal_campgrounds.filter_country) IS NOT NULL
          THEN public.normalize_listing_country(search_seasonal_campgrounds.filter_country)
        ELSE ''
      END AS country_norm
    FROM public.normalize_campground_site_filter_params(
      search_seasonal_campgrounds.require_amps,
      search_seasonal_campgrounds.require_water,
      search_seasonal_campgrounds.require_sewer,
      search_seasonal_campgrounds.require_driveway_type,
      search_seasonal_campgrounds.min_rig_length,
      search_seasonal_campgrounds.stay_kind,
      search_seasonal_campgrounds.require_site_types,
      search_seasonal_campgrounds.max_price,
      NULL,
      NULL,
      v_guest_total
    ) AS n
  ),
  offers AS (
    SELECT
      c.id,
      c.name,
      c.description,
      c.address,
      c.city,
      c.province,
      c.country,
      c.website,
      c.phone,
      CASE WHEN c.location IS NULL THEN NULL
           ELSE public.st_y(c.location::public.geometry) END AS latitude,
      CASE WHEN c.location IS NULL THEN NULL
           ELSE public.st_x(c.location::public.geometry) END AS longitude,
      c.currency AS price_currency,
      c.cover_photo,
      se.id AS season_id,
      se.name AS season_name,
      se.start_date AS season_start,
      se.end_date AS season_end,
      min(public.seasonal_effective_rate(se.id, s.id)) AS seasonal_rate
    FROM public.campgrounds AS c
    CROSS JOIN params AS p
    JOIN public.campground_seasons AS se ON se.campground_id = c.id
    JOIN public.sites AS s ON s.campground_id = c.id
    JOIN public.site_types AS st ON st.id = s.site_type_id
    WHERE c.active
      AND (
        v_geog IS NULL
        OR (
          c.location IS NOT NULL
          AND public.ST_DWithin(
            c.location,
            v_geog,
            coalesce(v_radius, 0)
          )
        )
      )
      AND se.active
      AND se.start_date >= ((timezone('utc', now()))::date - 1)
      AND s.stay_mode IN ('seasonal', 'both')
      AND public.seasonal_site_is_available(se.id, s.id)
      AND (
        p.q_pat IS NULL
        OR public.immutable_unaccent(c.name)
             ILIKE '%' || public.immutable_unaccent(p.q_pat) || '%' ESCAPE '\'
        OR (
          c.city IS NOT NULL
          AND public.immutable_unaccent(c.city)
               ILIKE '%' || public.immutable_unaccent(p.q_pat) || '%' ESCAPE '\'
        )
        OR (
          c.province IS NOT NULL
          AND public.immutable_unaccent(c.province)
               ILIKE '%' || public.immutable_unaccent(p.q_pat) || '%' ESCAPE '\'
        )
        OR (
          p.q_raw IS NOT NULL
          AND char_length(p.q_raw) >= 4
          AND (
            public.immutable_unaccent(p.q_raw)
              OPERATOR(extensions.<%) public.immutable_unaccent(c.name)
            OR (
              c.city IS NOT NULL
              AND public.immutable_unaccent(p.q_raw)
                OPERATOR(extensions.<%) public.immutable_unaccent(c.city)
            )
          )
        )
      )
      AND (
        p.province_aliases_norm IS NULL
        OR lower(btrim(c.province)) = ANY (p.province_aliases_norm)
      )
      AND (p.country_norm IS NULL OR c.country = p.country_norm)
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
      AND (
        cardinality(p.amps_filter) = 0
        OR (
          (0 = ANY (p.amps_filter) AND cardinality(s.electricity_amps) = 0)
          OR s.electricity_amps && array_remove(p.amps_filter, 0::smallint)
        )
      )
      AND (
        cardinality(p.required_codes) = 0
        OR (
          SELECT count(DISTINCT am.code)
          FROM public.site_amenities AS sa
          JOIN public.amenities AS am ON am.id = sa.amenity_id
          WHERE sa.site_id = s.id
            AND am.code = ANY (p.required_codes)
        ) = cardinality(p.required_codes)
      )
      AND (p.driveway_filter IS NULL OR s.driveway_type = p.driveway_filter)
      AND (
        p.min_rig IS NULL
        OR (s.max_rig_length IS NOT NULL AND s.max_rig_length >= p.min_rig)
      )
      AND (
        p.stay_kind_norm IS NULL
        OR (p.stay_kind_norm = 'lodging' AND st.is_lodging)
        OR (p.stay_kind_norm = 'camping' AND NOT st.is_lodging)
      )
      AND (
        p.site_types_filter IS NOT NULL
        AND (
          cardinality(p.site_types_filter) = 0
          OR st.code = ANY (p.site_types_filter)
        )
      )
      AND (
        NOT v_party_set
        OR s.max_guests >= public.stay_party_capacity_count(
          search_seasonal_campgrounds.guest_count,
          v_adults,
          v_child_ages,
          public.campground_age_bands_snapshot(c.id)
        )
      )
      AND (
        v_pets = 0
        OR (
          public.campground_is_pet_friendly(c.id)
          AND (s.max_pets IS NULL OR s.max_pets >= v_pets)
        )
      )
      AND (
        p.max_price_norm IS NULL
        OR public.seasonal_effective_rate(se.id, s.id) <= public.convert_currency_amount(
          p.max_price_norm,
          p.display_currency_norm,
          c.currency
        )
      )
    GROUP BY
      c.id, c.name, c.description, c.address, c.city, c.province, c.country,
      c.website, c.phone, c.location, c.currency, c.cover_photo,
      se.id, se.name, se.start_date, se.end_date
  ),
  picked AS (
    SELECT DISTINCT ON (o.id) o.*
    FROM offers AS o
    ORDER BY o.id, o.season_start, o.seasonal_rate
  )
  SELECT
    pk.id,
    pk.name,
    pk.description,
    pk.address,
    pk.city,
    pk.province,
    pk.country,
    pk.website,
    pk.phone,
    pk.latitude,
    pk.longitude,
    pk.seasonal_rate,
    pk.price_currency,
    pk.cover_photo,
    stats.average_rating,
    coalesce(stats.review_count, 0)::integer,
    pk.season_id,
    pk.season_name,
    pk.season_start,
    pk.season_end,
    pk.seasonal_rate
  FROM picked AS pk
  LEFT JOIN public.v_campground_review_stats AS stats
    ON stats.campground_id = pk.id
  ORDER BY
    CASE WHEN v_sort = 'name' THEN pk.name END ASC NULLS LAST,
    CASE WHEN v_sort = 'name-desc' THEN pk.name END DESC NULLS LAST,
    CASE WHEN v_sort = 'city' THEN pk.city END ASC NULLS LAST,
    CASE WHEN v_sort = 'province' THEN pk.province END ASC NULLS LAST,
    CASE WHEN v_sort = 'price' THEN public.convert_currency_amount(
      pk.seasonal_rate, pk.price_currency, coalesce(public.normalize_listing_currency(search_seasonal_campgrounds.filter_currency), 'CAD')
    ) END ASC NULLS LAST,
    CASE WHEN v_sort = 'price-desc' THEN public.convert_currency_amount(
      pk.seasonal_rate, pk.price_currency, coalesce(public.normalize_listing_currency(search_seasonal_campgrounds.filter_currency), 'CAD')
    ) END DESC NULLS LAST,
    CASE WHEN v_sort = 'rating' THEN stats.average_rating END DESC NULLS LAST,
    pk.name ASC
  LIMIT v_limit;
END;
$$;
CREATE OR REPLACE FUNCTION public.search_seasonal_campgrounds_near(
  lat double precision,
  lng double precision,
  radius_m double precision,
  q text DEFAULT NULL,
  province_aliases text[] DEFAULT NULL,
  require_amps smallint[] DEFAULT NULL,
  require_water boolean DEFAULT false,
  require_sewer boolean DEFAULT false,
  require_dump_station boolean DEFAULT false,
  require_driveway_type text DEFAULT NULL,
  min_rig_length numeric DEFAULT NULL,
  stay_kind text DEFAULT NULL,
  require_site_types text[] DEFAULT NULL,
  max_price numeric DEFAULT NULL,
  require_amenity_codes text[] DEFAULT NULL,
  filter_currency text DEFAULT NULL,
  sort_key text DEFAULT 'distance',
  result_limit integer DEFAULT 200,
  guest_count integer DEFAULT NULL,
  p_adults integer DEFAULT NULL,
  p_child_ages smallint[] DEFAULT NULL,
  p_pets integer DEFAULT NULL,
  filter_country text DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  name text,
  description text,
  address text,
  city text,
  province text,
  country text,
  website text,
  phone text,
  latitude double precision,
  longitude double precision,
  distance_m double precision,
  min_price_per_night numeric,
  price_currency text,
  cover_photo text,
  average_rating numeric,
  review_count integer,
  season_id uuid,
  season_name text,
  season_start date,
  season_end date,
  seasonal_rate numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_sort text;
  v_limit integer;
  v_geog public.geography;
  v_radius double precision;
BEGIN
  IF lat IS NULL OR lng IS NULL OR radius_m IS NULL
     OR lat IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)
     OR lng IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)
     OR radius_m IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)
     OR lat < -90 OR lat > 90
     OR lng < -180 OR lng > 180
     OR (lat = 0 AND lng = 0) THEN
    RETURN;
  END IF;

  v_geog := public.ST_SetSRID(public.ST_MakePoint(lng, lat), 4326)::public.geography;
  v_radius := least(greatest(radius_m, 0), 1000000);
  v_sort := CASE
    WHEN lower(btrim(coalesce(sort_key, 'distance'))) IN (
      'distance', 'name', 'name-desc', 'city', 'province', 'price', 'price-desc', 'rating'
    ) THEN lower(btrim(sort_key))
    ELSE 'distance'
  END;
  v_limit := least(greatest(coalesce(result_limit, 200), 1), 500);

  RETURN QUERY
  SELECT
    s.id,
    s.name,
    s.description,
    s.address,
    s.city,
    s.province,
    s.country,
    s.website,
    s.phone,
    s.latitude,
    s.longitude,
    public.ST_Distance(c.location, v_geog),
    s.min_price_per_night,
    s.price_currency,
    s.cover_photo,
    s.average_rating,
    s.review_count,
    s.season_id,
    s.season_name,
    s.season_start,
    s.season_end,
    s.seasonal_rate
  FROM public.search_seasonal_campgrounds(
    q, province_aliases, require_amps, require_water, require_sewer,
    require_dump_station, require_driveway_type, min_rig_length, stay_kind,
    require_site_types, max_price, require_amenity_codes, filter_currency,
    CASE WHEN v_sort = 'distance' THEN 'name' ELSE v_sort END,
    500,
    guest_count, p_adults, p_child_ages, p_pets, filter_country,
    lat, lng, radius_m
  ) AS s
  JOIN public.campgrounds AS c ON c.id = s.id
  WHERE c.location IS NOT NULL
    AND public.ST_DWithin(c.location, v_geog, v_radius)
  ORDER BY
    CASE WHEN v_sort = 'distance' THEN public.ST_Distance(c.location, v_geog) END ASC NULLS LAST,
    CASE WHEN v_sort = 'name' THEN s.name END ASC NULLS LAST,
    CASE WHEN v_sort = 'name-desc' THEN s.name END DESC NULLS LAST,
    CASE WHEN v_sort = 'city' THEN s.city END ASC NULLS LAST,
    CASE WHEN v_sort = 'province' THEN s.province END ASC NULLS LAST,
    CASE WHEN v_sort = 'price' THEN public.convert_currency_amount(
      s.seasonal_rate, s.price_currency, coalesce(public.normalize_listing_currency(filter_currency), 'CAD')
    ) END ASC NULLS LAST,
    CASE WHEN v_sort = 'price-desc' THEN public.convert_currency_amount(
      s.seasonal_rate, s.price_currency, coalesce(public.normalize_listing_currency(filter_currency), 'CAD')
    ) END DESC NULLS LAST,
    CASE WHEN v_sort = 'rating' THEN s.average_rating END DESC NULLS LAST,
    s.name ASC
  LIMIT v_limit;
END;
$$;

-- Keep anonymize in sync: clear preferred_currency.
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

  UPDATE public.profiles AS p
  SET
    full_name = NULL,
    email = v_anon_email,
    default_rig_length = NULL,
    preferred_rig_unit = NULL,
    preferred_site_type_id = NULL,
    notification_preferences = NULL,
    email_booking_updates = true,
    email_on_new_message = true,
    preferred_currency = NULL,
    role_id = v_guest_role_id,
    deleted_at = COALESCE(p.deleted_at, now()),
    updated_at = now()
  WHERE p.id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'profile not found'
      USING ERRCODE = 'P0002';
  END IF;

  DELETE FROM public.campground_bookmarks AS b
  WHERE b.user_id = p_user_id;

  IF to_regclass('public.notifications') IS NOT NULL THEN
    DELETE FROM public.notifications AS n
    WHERE n.recipient_user_id = p_user_id;
  END IF;

  IF to_regclass('public.user_notification_preferences') IS NOT NULL THEN
    DELETE FROM public.user_notification_preferences AS pref
    WHERE pref.user_id = p_user_id;
  END IF;

  IF to_regclass('public.campground_review_flags') IS NOT NULL THEN
    DELETE FROM public.campground_review_flags AS f
    WHERE f.reporter_id = p_user_id;
  END IF;

  SELECT public._campy_booking_status_id('pending') INTO v_pending;
  SELECT public._campy_booking_status_id('cancelled') INTO v_cancelled;
  IF v_pending IS NOT NULL AND v_cancelled IS NOT NULL THEN
    UPDATE public.bookings AS b
    SET
      status_id = v_cancelled,
      hold_expires_at = NULL,
      pending_since = NULL,
      updated_at = clock_timestamp()
    WHERE b.user_id = p_user_id
      AND b.status_id = v_pending;
  END IF;

  IF to_regclass('public.campground_reviews') IS NOT NULL THEN
    UPDATE public.campground_reviews AS r
    SET
      author_display_name = NULL,
      updated_at = now()
    WHERE r.user_id = p_user_id
      AND r.author_display_name IS NOT NULL;
  END IF;
END;
$$;

COMMENT ON FUNCTION public.anonymize_profile_for_deletion(uuid) IS
  'Soft-delete + strip PII + demote to user; reset email_booking_updates and '
  'email_on_new_message; clear preferred_currency, campground_bookmarks, '
  'notifications, and notification preferences; delete all campground_review_flags '
  '(incl. actioned) for reporter privacy over audit; cancel open pending bookings '
  '(#80/#82/B6/#103/#235/#241); clear campground_reviews.author_display_name (#102). '
  'service_role only.';

COMMENT ON FUNCTION public.search_campgrounds(
  text, text[], smallint[], boolean, boolean, boolean, text, numeric, text, text[],
  numeric, text[], text, text, integer, date, date, integer, integer, smallint[],
  integer, text
) IS
  'Guest campground search. filter_currency is the guest display currency; '
  'max_price and price sort convert listing amounts with cached FX rates. '
  'Returned min_price_per_night stays in the park listing currency (#241).';

COMMENT ON FUNCTION public.search_campgrounds_near(
  double precision, double precision, double precision, text, text[], smallint[],
  boolean, boolean, boolean, text, numeric, text, text[], numeric, text[], text,
  text, integer, date, date, integer, integer, smallint[], integer, text
) IS
  'Guest near search. filter_currency is the guest display currency; '
  'max_price and price sort convert listing amounts with cached FX rates (#241).';

COMMIT;

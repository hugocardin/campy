-- Issue 193 slice 2: guest seasonal search, park seasonal view, self-booking.
-- Leave issue 193 open. Apply after merge. Do not apply to shared/live Supabase from this PR.
-- Timestamp sits after 20261224120000_seasonal_camping_slice1.sql.
-- Season-total rate. Inclusive season end. Renewal holds occupy the site.
-- No Stripe. No installment rows.

BEGIN;

-- ---------------------------------------------------------------------------
-- Nightly quotes skip seasonal-only sites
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
  p_check_out date DEFAULT NULL,
  p_guests integer DEFAULT NULL,
  p_adults integer DEFAULT NULL,
  p_child_ages smallint[] DEFAULT NULL,
  p_pets integer DEFAULT NULL
)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT min(priced.effective)
  FROM (
    SELECT
      public.site_effective_nightly_price(
        s.price_per_night_base,
        s.pricing_rules,
        p_check_in,
        p_check_out,
        p_guests,
        p_adults,
        p_child_ages,
        party.bands,
        p_pets,
        c.pet_fee_amount,
        c.pet_fee_mode
      ) AS effective
    FROM (
      SELECT public.campground_age_bands_snapshot(p_campground_id) AS bands
    ) AS snap
    CROSS JOIN LATERAL (
      SELECT
        snap.bands,
        public.stay_party_capacity_count(
          p_guests, p_adults, p_child_ages, snap.bands
        ) AS capacity_count
    ) AS party
    CROSS JOIN public.sites AS s
    JOIN public.campgrounds AS c ON c.id = s.campground_id
    JOIN public.site_types AS st ON st.id = s.site_type_id
    WHERE s.campground_id = p_campground_id
      AND s.stay_mode IS DISTINCT FROM 'seasonal'
      AND (
        public.normalize_pet_count(p_pets) = 0
        OR (
          public.campground_is_pet_friendly(p_campground_id)
          AND (
            s.max_pets IS NULL
            OR s.max_pets >= public.normalize_pet_count(p_pets)
          )
        )
      )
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
        party.capacity_count IS NULL
        OR s.max_guests >= party.capacity_count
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
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date,
  integer, integer, smallint[], integer
) IS
  'MIN effective nightly over matching sites. Seasonal-only sites are excluded '
  'from nightly quotes (#193). Capacity uses counts_toward_capacity when the park '
  'has age bands; otherwise every guest counts.';

CREATE OR REPLACE FUNCTION public.quote_nightly_site(
  p_site_id uuid,
  p_check_in date,
  p_check_out date,
  p_guests integer DEFAULT NULL,
  p_adults integer DEFAULT NULL,
  p_child_ages smallint[] DEFAULT NULL,
  p_pets integer DEFAULT NULL
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_mode text;
  v_base numeric;
  v_rules jsonb;
  v_park uuid;
  v_active boolean;
  v_pet_amount numeric;
  v_pet_mode text;
  v_bands jsonb;
BEGIN
  IF p_site_id IS NULL
     OR p_check_in IS NULL
     OR p_check_out IS NULL
     OR p_check_out <= p_check_in THEN
    RETURN NULL;
  END IF;

  SELECT s.stay_mode, s.price_per_night_base, s.pricing_rules, s.campground_id,
         c.active, c.pet_fee_amount, c.pet_fee_mode
    INTO v_mode, v_base, v_rules, v_park, v_active, v_pet_amount, v_pet_mode
  FROM public.sites AS s
  JOIN public.campgrounds AS c ON c.id = s.campground_id
  WHERE s.id = p_site_id;

  IF NOT FOUND OR v_active IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  -- Seasonal-only sites are not nightly-quotable (#193 slice 2).
  IF v_mode = 'seasonal' THEN
    RETURN NULL;
  END IF;
  IF NOT search_private.site_stay_is_free(p_site_id, p_check_in, p_check_out) THEN
    RETURN NULL;
  END IF;

  v_bands := public.campground_age_bands_snapshot(v_park);
  RETURN public.site_stay_total_price(
    v_base,
    coalesce(v_rules, '{}'::jsonb),
    p_check_in,
    p_check_out,
    p_guests,
    p_adults,
    p_child_ages,
    v_bands,
    p_pets,
    v_pet_amount,
    v_pet_mode
  );
END;
$$;

COMMENT ON FUNCTION public.quote_nightly_site(
  uuid, date, date, integer, integer, smallint[], integer
) IS
  'Nightly stay total for one site. NULL when the site is seasonal-only, the park '
  'is inactive, or the nights are not free (#193 slice 2).';

REVOKE ALL ON FUNCTION public.quote_nightly_site(
  uuid, date, date, integer, integer, smallint[], integer
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.quote_nightly_site(
  uuid, date, date, integer, integer, smallint[], integer
) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Seasonal availability
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.seasonal_window_is_free(
  p_site_id uuid,
  p_check_in date,
  p_check_out date
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    p_site_id IS NOT NULL
    AND p_check_in IS NOT NULL
    AND p_check_out IS NOT NULL
    AND p_check_out > p_check_in
    AND EXISTS (
      SELECT 1
      FROM public.sites AS s
      JOIN public.campgrounds AS c ON c.id = s.campground_id
      WHERE s.id = p_site_id
        AND c.active
        AND s.stay_mode IN ('seasonal', 'both')
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.bookings AS b
      WHERE b.site_id = p_site_id
        AND b.status_id IN (1, 2, 5)
        AND daterange(b.check_in, b.check_out, '[)')
            && daterange(p_check_in, p_check_out, '[)')
        AND (
          b.status_id = 2
          OR (
            b.status_id = 1
            AND (
              b.hold_expires_at IS NULL
              OR b.hold_expires_at > now()
            )
          )
          OR (
            b.status_id = 5
            AND public.seasonal_renewal_hold_is_live(b.id)
          )
        )
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.site_availability_blocks AS blk
      WHERE blk.site_id = p_site_id
        AND daterange(blk.starts_on, blk.ends_on, '[)')
            && daterange(p_check_in, p_check_out, '[)')
    );
$$;

COMMENT ON FUNCTION public.seasonal_window_is_free(uuid, date, date) IS
  'True when a seasonal-eligible site is free of live pending/confirmed stays, '
  'live renewal holds, and availability blocks for half-open [check_in, check_out). '
  'No nightly 90-night cap. SECURITY DEFINER; boolean only.';

REVOKE ALL ON FUNCTION public.seasonal_window_is_free(uuid, date, date) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.seasonal_site_is_available(
  p_season_id uuid,
  p_site_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.campground_seasons AS se
    JOIN public.sites AS s
      ON s.id = p_site_id
     AND s.campground_id = se.campground_id
    WHERE se.id = p_season_id
      AND se.active
      AND se.start_date >= ((timezone('utc', now()))::date - 1)
      AND s.stay_mode IN ('seasonal', 'both')
      AND public.seasonal_effective_rate(se.id, s.id) IS NOT NULL
      AND public.seasonal_window_is_free(
        s.id, se.start_date, se.end_date + 1
      )
  );
$$;

COMMENT ON FUNCTION public.seasonal_site_is_available(uuid, uuid) IS
  'True when the site can be self-booked for the active season: seasonal-eligible, '
  'rated, season start not in the past, and the inclusive season window is free.';

REVOKE ALL ON FUNCTION public.seasonal_site_is_available(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.seasonal_site_is_available(uuid, uuid)
  TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Guest park seasonal view
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.list_guest_campground_seasonal(
  p_campground_id uuid
)
RETURNS TABLE (
  season_id uuid,
  season_name text,
  start_date date,
  end_date date,
  site_id uuid,
  site_name text,
  stay_mode text,
  seasonal_rate numeric,
  available boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    se.id,
    se.name,
    se.start_date,
    se.end_date,
    s.id,
    s.name,
    s.stay_mode,
    public.seasonal_effective_rate(se.id, s.id),
    public.seasonal_site_is_available(se.id, s.id)
  FROM public.campgrounds AS c
  JOIN public.campground_seasons AS se ON se.campground_id = c.id
  JOIN public.sites AS s ON s.campground_id = c.id
  WHERE c.id = p_campground_id
    AND c.active
    AND se.active
    AND se.start_date >= ((timezone('utc', now()))::date - 1)
    AND s.stay_mode IN ('seasonal', 'both')
    AND public.seasonal_effective_rate(se.id, s.id) IS NOT NULL
  ORDER BY se.start_date, s.name;
$$;

COMMENT ON FUNCTION public.list_guest_campground_seasonal(uuid) IS
  'Guest seasonal view: bookable active seasons, season-total rates, and whether '
  'each seasonal-eligible site is available. Inactive parks return no rows.';

REVOKE ALL ON FUNCTION public.list_guest_campground_seasonal(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_guest_campground_seasonal(uuid)
  TO anon, authenticated, service_role;


-- ---------------------------------------------------------------------------
-- Seasonal search
-- ---------------------------------------------------------------------------

-- Replace the pre-review signature if a local database already applied it.
DROP FUNCTION IF EXISTS public.search_seasonal_campgrounds(
  text, text[], smallint[], boolean, boolean, boolean, text, numeric, text,
  text[], numeric, text[], text, text, integer, integer, integer, smallint[],
  integer, text
);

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
      CASE
        WHEN search_seasonal_campgrounds.filter_currency IS NULL
          OR btrim(search_seasonal_campgrounds.filter_currency) = '' THEN NULL
        ELSE public.normalize_listing_currency(search_seasonal_campgrounds.filter_currency)
      END AS currency_norm,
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
      AND (p.currency_norm IS NULL OR c.currency = p.currency_norm)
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
        OR public.seasonal_effective_rate(se.id, s.id) <= p.max_price_norm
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
    CASE WHEN v_sort = 'price' THEN pk.seasonal_rate END ASC NULLS LAST,
    CASE WHEN v_sort = 'price-desc' THEN pk.seasonal_rate END DESC NULLS LAST,
    CASE WHEN v_sort = 'rating' THEN stats.average_rating END DESC NULLS LAST,
    pk.name ASC
  LIMIT v_limit;
END;
$$;

COMMENT ON FUNCTION public.search_seasonal_campgrounds(
  text, text[], smallint[], boolean, boolean, boolean, text, numeric, text,
  text[], numeric, text[], text, text, integer, integer, integer, smallint[],
  integer, text, double precision, double precision, double precision
) IS
  'Guest seasonal search (#193 slice 2). Parks with a bookable active season and '
  'at least one available seasonal-eligible site. seasonal_rate is the season total. '
  'Nightly stay dates are not applied. Optional lat/lng/radius filter before LIMIT.';

REVOKE ALL ON FUNCTION public.search_seasonal_campgrounds(
  text, text[], smallint[], boolean, boolean, boolean, text, numeric, text,
  text[], numeric, text[], text, text, integer, integer, integer, smallint[],
  integer, text, double precision, double precision, double precision
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.search_seasonal_campgrounds(
  text, text[], smallint[], boolean, boolean, boolean, text, numeric, text,
  text[], numeric, text[], text, text, integer, integer, integer, smallint[],
  integer, text, double precision, double precision, double precision
) FROM anon;
GRANT EXECUTE ON FUNCTION public.search_seasonal_campgrounds(
  text, text[], smallint[], boolean, boolean, boolean, text, numeric, text,
  text[], numeric, text[], text, text, integer, integer, integer, smallint[],
  integer, text, double precision, double precision, double precision
) TO anon, authenticated;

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
    CASE WHEN v_sort = 'price' THEN s.seasonal_rate END ASC NULLS LAST,
    CASE WHEN v_sort = 'price-desc' THEN s.seasonal_rate END DESC NULLS LAST,
    CASE WHEN v_sort = 'rating' THEN s.average_rating END DESC NULLS LAST,
    s.name ASC
  LIMIT v_limit;
END;
$$;

COMMENT ON FUNCTION public.search_seasonal_campgrounds_near(
  double precision, double precision, double precision, text, text[], smallint[],
  boolean, boolean, boolean, text, numeric, text, text[], numeric, text[], text,
  text, integer, integer, integer, smallint[], integer, text
) IS
  'Guest seasonal near search (#193 slice 2). Same seasonal availability rules as '
  'search_seasonal_campgrounds, limited to the radius.';

REVOKE ALL ON FUNCTION public.search_seasonal_campgrounds_near(
  double precision, double precision, double precision, text, text[], smallint[],
  boolean, boolean, boolean, text, numeric, text, text[], numeric, text[], text,
  text, integer, integer, integer, smallint[], integer, text
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_seasonal_campgrounds_near(
  double precision, double precision, double precision, text, text[], smallint[],
  boolean, boolean, boolean, text, numeric, text, text[], numeric, text[], text,
  text, integer, integer, integer, smallint[], integer, text
) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- Direct seasonal self-booking (pending hold)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_seasonal_booking(
  p_site_id uuid,
  p_season_id uuid,
  p_guests integer DEFAULT NULL,
  p_adults integer DEFAULT NULL,
  p_child_ages smallint[] DEFAULT NULL,
  p_pets integer DEFAULT NULL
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
  v_commission_type text;
  v_commission_value numeric(8, 2);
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
         ct.name, c.commission_value
    INTO v_mode, v_park, v_max_guests, v_max_pets, v_active,
         v_commission_type, v_commission_value
  FROM public.sites AS s
  JOIN public.campgrounds AS c ON c.id = s.campground_id
  LEFT JOIN public.commission_types AS ct ON ct.id = c.commission_type_id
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

  IF v_commission_type = 'percent' THEN
    v_commission := LEAST(
      round(v_rate * COALESCE(v_commission_value, 0) / 100.0, 2),
      999999.99
    );
  ELSIF v_commission_type = 'fixed' THEN
    v_commission := LEAST(COALESCE(v_commission_value, 0), v_rate, 999999.99);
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
  uuid, uuid, integer, integer, smallint[], integer
) IS
  'Guest seasonal self-book (#193 slice 2). Pending hold for the inclusive season '
  'window at the season-total rate. Locks the site and rejects overlapping nightly '
  'stays, seasonal stays, and live renewal holds. No Stripe.';

REVOKE ALL ON FUNCTION public.create_seasonal_booking(
  uuid, uuid, integer, integer, smallint[], integer
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_seasonal_booking(
  uuid, uuid, integer, integer, smallint[], integer
) FROM anon;
GRANT EXECUTE ON FUNCTION public.create_seasonal_booking(
  uuid, uuid, integer, integer, smallint[], integer
) TO authenticated, service_role;

COMMIT;

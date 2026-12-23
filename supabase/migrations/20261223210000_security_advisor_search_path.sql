-- Issue 198: lock search_path on the advisor-flagged helpers, drop unused
-- anon EXECUTE on current_user_role_code(), and inline the guest text-match
-- predicate into the already-locked search RPCs.
--
-- campground_text_matches was left without SET search_path so PostgreSQL could
-- inline it and use the GIN trigram indexes. Pinning search_path would block
-- that inlining. Recreate search_campgrounds, search_campgrounds_near, and
-- suggest_campgrounds with the same predicate inlined, then drop the helper.
-- Leave issue 198 open. Apply this file only after merge.

BEGIN;

ALTER FUNCTION public._campy_booking_status_id(text)
  SET search_path = '';

ALTER FUNCTION public._campy_normalize_owner_reply(text)
  SET search_path = '';

ALTER FUNCTION public.update_timestamp()
  SET search_path = '';

COMMENT ON FUNCTION public._campy_booking_status_id(text) IS
  'Lookup booking_statuses.id by name (#82). SECURITY INVOKER; EXECUTE service_role '
  'only. Called from DEFINER triggers/RPCs. search_path locked (#198).';

COMMENT ON FUNCTION public._campy_normalize_owner_reply(text) IS
  'Normalize owner_reply: CRLF→LF, Unicode spaces→space, strip ZWSP/WJ/BOM '
  '(keep ZWNJ/ZWJ in stored text); ZWJ/ZWNJ/space-only → NULL. L2.5 (#118). '
  'search_path locked (#198).';

COMMENT ON FUNCTION public.update_timestamp() IS
  'Legacy BEFORE UPDATE helper that stamps NEW.updated_at. No live triggers '
  'currently attach it. search_path locked (#198).';

CREATE OR REPLACE FUNCTION public.search_campgrounds(q text DEFAULT NULL::text, province_aliases text[] DEFAULT NULL::text[], require_amps smallint[] DEFAULT NULL::smallint[], require_water boolean DEFAULT false, require_sewer boolean DEFAULT false, require_dump_station boolean DEFAULT false, require_driveway_type text DEFAULT NULL::text, min_rig_length numeric DEFAULT NULL::numeric, stay_kind text DEFAULT NULL::text, require_site_types text[] DEFAULT NULL::text[], max_price numeric DEFAULT NULL::numeric, require_amenity_codes text[] DEFAULT NULL::text[], filter_currency text DEFAULT NULL::text, sort_key text DEFAULT 'name'::text, result_limit integer DEFAULT 200, check_in date DEFAULT NULL::date, check_out date DEFAULT NULL::date, guest_count integer DEFAULT NULL::integer, p_adults integer DEFAULT NULL::integer, p_child_ages smallint[] DEFAULT NULL::smallint[], p_pets integer DEFAULT NULL::integer)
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
      p.sort_currency_pref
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
            -- Preferred currency first so LIMIT cannot starve other currencies (#51).
            CASE
              WHEN v_sort IN ('price', 'price-desc')
                THEN (f.currency IS DISTINCT FROM f.sort_currency_pref)::int
            END ASC,
            CASE WHEN v_sort = 'price' THEN f.min_price_early END ASC NULLS LAST,
            CASE WHEN v_sort = 'price-desc' THEN f.min_price_early END DESC NULLS LAST,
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

CREATE OR REPLACE FUNCTION public.search_campgrounds_near(lat double precision, lng double precision, radius_m double precision, q text DEFAULT NULL::text, province_aliases text[] DEFAULT NULL::text[], require_amps smallint[] DEFAULT NULL::smallint[], require_water boolean DEFAULT false, require_sewer boolean DEFAULT false, require_dump_station boolean DEFAULT false, require_driveway_type text DEFAULT NULL::text, min_rig_length numeric DEFAULT NULL::numeric, stay_kind text DEFAULT NULL::text, require_site_types text[] DEFAULT NULL::text[], max_price numeric DEFAULT NULL::numeric, require_amenity_codes text[] DEFAULT NULL::text[], filter_currency text DEFAULT NULL::text, sort_key text DEFAULT 'distance'::text, result_limit integer DEFAULT 200, check_in date DEFAULT NULL::date, check_out date DEFAULT NULL::date, guest_count integer DEFAULT NULL::integer, p_adults integer DEFAULT NULL::integer, p_child_ages smallint[] DEFAULT NULL::smallint[], p_pets integer DEFAULT NULL::integer)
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
      o.guest_count_norm,
      o.has_site_filters,
      o.price_sort,
      o.sort_currency_pref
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
            CASE
              WHEN v_sort IN ('price', 'price-desc')
                THEN (f.currency IS DISTINCT FROM f.sort_currency_pref)::int
            END ASC,
            CASE WHEN v_sort = 'price' THEN f.min_price_early END ASC NULLS LAST,
            CASE WHEN v_sort = 'price-desc' THEN f.min_price_early END DESC NULLS LAST,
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

CREATE OR REPLACE FUNCTION public.suggest_campgrounds(q text, result_limit integer DEFAULT 8)
 RETURNS TABLE(id uuid, name text, city text, province text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $$
DECLARE
  v_lim integer;
BEGIN
  PERFORM public.campground_search_prepare();
  v_lim := least(greatest(coalesce(result_limit, 8), 1), 20);

  RETURN QUERY
  WITH params AS (
    SELECT
      nullif(left(btrim(coalesce(suggest_campgrounds.q, '')), 100), '') AS q_raw,
      nullif(
        replace(
          replace(
            replace(
              left(btrim(coalesce(suggest_campgrounds.q, '')), 100),
              '\',
              '\\'
            ),
            '%',
            '\%'
          ),
          '_',
          '\_'
        ),
        ''
      ) AS q_pat
  )
  SELECT
    c.id,
    c.name,
    c.city,
    c.province
  FROM public.campgrounds AS c
  CROSS JOIN params AS p
  WHERE c.active = true
    AND p.q_pat IS NOT NULL
    AND char_length(p.q_raw) >= 3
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
  ORDER BY
    extensions.word_similarity(
      public.immutable_unaccent(p.q_raw),
      public.immutable_unaccent(c.name)
    ) DESC,
    c.name ASC,
    c.id ASC
  LIMIT v_lim;
END;
$$;

COMMENT ON FUNCTION public.search_campgrounds(
  text, text[], smallint[], boolean, boolean, boolean, text, numeric, text, text[],
  numeric, text[], text, text, integer, date, date, integer, integer, smallint[], integer
) IS
  'Guest campground search. Optional p_adults/p_child_ages price and capacity-filter '
  'per park age bands; legacy guest_count treats everyone as adults. '
  'Optional p_pets filters max_pets and adds the park pet fee. Omitted or zero pets keep prior search. '
  'EXECUTE anon/authenticated only. Text match inlined for GIN trigram indexes (#198).';

COMMENT ON FUNCTION public.search_campgrounds_near(
  double precision, double precision, double precision, text, text[], smallint[],
  boolean, boolean, boolean, text, numeric, text, text[], numeric, text[], text,
  text, integer, date, date, integer, integer, smallint[], integer
) IS
  'Guest near search. Radius clamped to 1000 km. Optional p_adults/p_child_ages '
  'price and capacity-filter per park age bands; legacy guest_count treats everyone as adults. '
  'Optional p_pets filters max_pets and adds the park pet fee. Omitted or zero pets keep prior search. '
  'Text match inlined for GIN trigram indexes (#198).';

COMMENT ON FUNCTION public.suggest_campgrounds(text, integer) IS
  'Guest autocomplete: active campgrounds by unaccent/<% ; LIMIT 1–20 (#24). '
  'Text match inlined for GIN trigram indexes (#198).';

DROP FUNCTION public.campground_text_matches(text, text, text, text, text);

-- current_user_role_code() is SECURITY DEFINER. Live callers:
--   * authenticated RLS on commission_types
--   * restrict_campground_updates (SECURITY DEFINER trigger)
-- No anon RLS policy, view, or guest RPC needs EXECUTE. The app reads roles
-- from profiles / user_roles, not this RPC. PUBLIC still holds EXECUTE, so
-- revoke PUBLIC as well as anon; keep authenticated and service_role.
REVOKE ALL ON FUNCTION public.current_user_role_code() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.current_user_role_code() FROM anon;
GRANT EXECUTE ON FUNCTION public.current_user_role_code() TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_user_role_code() TO service_role;

COMMENT ON FUNCTION public.current_user_role_code() IS
  'Role code for auth.uid() from profiles/user_roles. SECURITY DEFINER. '
  'EXECUTE authenticated + service_role; anon revoked (#198) — guest pages '
  'do not call this helper. Authenticated commission_types RLS and the '
  'restrict_campground_updates trigger still need it.';

COMMIT;

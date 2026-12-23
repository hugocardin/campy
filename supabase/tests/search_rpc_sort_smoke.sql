-- Search RPC sort-key smoke (#107 / #129).
--
-- Calls public.search_campgrounds (list) and public.search_campgrounds_near once
-- per CAMPGROUND_SORT_KEYS entry as anon and as authenticated — unfiltered and
-- with a representative filter bag (guest_count / p_adults / p_child_ages /
-- p_pets / dates / amps / max_price) so guest_count_norm and party branches actually run.
-- Catches missing columns / EXECUTE grants / security_invoker RLS regressions
-- (e.g. the near-RPC guest_count_norm break that shipped without CI signal).
-- Also fails if service_role regained EXECUTE on site_stay_is_free /
-- search_campgrounds / search_campgrounds_near (#129 guest-only path).
--
-- Local fixture (#129): when both seeded parks are present, also assert
-- name vs name-desc ordering and a non-null average_rating on sort_key=rating.
--
-- Keep sort_keys below in sync with lib/campground-search.ts CAMPGROUND_SORT_KEYS.
-- scripts/search-rpc-sort-smoke.sh (+ lib/search-rpc-sort-smoke-sync.test.ts)
-- enforce that before / without a DB.
--
-- Run via: npm run test:search-rpc-smoke  (= --local PostGIS fixture)
-- Live opt-in: DATABASE_URL=… ./scripts/search-rpc-sort-smoke.sh --live
-- Prefer a transaction so SET LOCAL ROLE does not stick.
--
-- Live credential: prefer dedicated LOGIN search_smoke with
-- GRANT anon, authenticated … WITH INHERIT FALSE (see probe) — not postgres.

BEGIN;

DO $smoke$
DECLARE
  -- Must match CAMPGROUND_SORT_KEYS in lib/campground-search.ts (order free).
  sort_keys text[] := ARRAY[
    'name',
    'name-desc',
    'city',
    'province',
    'distance',
    'price',
    'price-desc',
    'rating'
  ];
  roles text[] := ARRAY['anon', 'authenticated'];
  role_name text;
  sort_key text;
  list_n bigint;
  near_n bigint;
  list_n_f bigint;
  near_n_f bigint;
  catalog_n bigint;
  expect_rows boolean;
  fixture_seeded boolean;
  origin_lat double precision;
  origin_lng double precision;
  -- search_campgrounds_near clamps radius to least(greatest(radius_raw, 0), 1000000).
  -- 200000 m still covers both seeded parks and stays inside that clamp.
  radius_m double precision := 200000;
  smoke_check_in date := (CURRENT_DATE + 7);
  smoke_check_out date := (CURRENT_DATE + 9);
  auth_jwt text := json_build_object(
    'sub', '00000000-0000-4000-8000-000000000107',
    'role', 'authenticated'
  )::text;
  -- PostgREST sets role=anon on the anon key; empty claims diverge from prod.
  anon_jwt text := json_build_object('role', 'anon')::text;
  err_state text;
  err_msg text;
  err_detail text;
  assert_sort text;
  expect_name text;
  got_name text;
  got_rating numeric;
  rpc_kind text;
  i integer;
  near_lat double precision;
  near_lng double precision;
  near_origin_id uuid;
  -- Fixed UUIDs from supabase/tests/fixtures/search-rpc-smoke/05_seed.sql
  seed_park_a uuid := '11111111-1111-4111-8111-111111111111';
  seed_park_b uuid := '44444444-4444-4444-8444-444444444444';
  -- (sort_key, expected first name) — Alpha=Banff/90, Smoke Test=Squamish/45 + review
  order_sorts text[] := ARRAY[
    'name',
    'name-desc',
    'price',
    'price-desc',
    'city'
  ];
  order_expect text[] := ARRAY[
    'Alpha Smoke Park',
    'Smoke Test Park',
    'Smoke Test Park',
    'Alpha Smoke Park',
    'Alpha Smoke Park'
  ];
  -- Near asserts run from both seed origins so a distance-tiebreak fallback
  -- cannot satisfy Smoke Test–first expectations when origin is that park.
  near_origin_ids uuid[] := ARRAY[
    '11111111-1111-4111-8111-111111111111'::uuid,
    '44444444-4444-4444-8444-444444444444'::uuid
  ];
BEGIN
  IF cardinality(sort_keys) IS NULL OR cardinality(sort_keys) = 0 THEN
    RAISE EXCEPTION 'sort_keys must be non-empty';
  END IF;

  -- #129: guest-only search. Default privileges re-grant service_role EXECUTE
  -- on DROP/CREATE of these RPCs — fail the smoke if that regresses.
  IF has_function_privilege(
       'service_role',
       'search_private.site_stay_is_free(uuid,date,date)',
       'execute'
     )
     OR has_function_privilege(
       'service_role',
       'public.search_campgrounds(text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,date,date,integer,integer,smallint[],integer,text)',
       'execute'
     )
     OR has_function_privilege(
       'service_role',
       'public.search_campgrounds_near(double precision,double precision,double precision,text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,date,date,integer,integer,smallint[],integer,text)',
       'execute'
     )
  THEN
    RAISE EXCEPTION
      'service_role must not have EXECUTE on guest search helpers (#129)';
  END IF;

  -- Catalog/origin as anon (+ claims) so expect_rows matches guest visibility
  -- regardless of login (postgres owner vs NOINHERIT search_smoke).
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);

  SELECT count(*) INTO catalog_n
  FROM public.campgrounds
  WHERE active
    AND location IS NOT NULL;

  expect_rows := catalog_n > 0;

  SELECT EXISTS (
    SELECT 1
    FROM public.campgrounds AS a
    JOIN public.campgrounds AS b ON true
    WHERE a.id = seed_park_a
      AND b.id = seed_park_b
      AND a.active
      AND b.active
  )
  INTO fixture_seeded;

  -- Deterministic origin (ORDER BY id). Prefer seed park A when fixture-seeded.
  IF fixture_seeded THEN
    SELECT public.ST_Y(c.location::geometry), public.ST_X(c.location::geometry)
    INTO origin_lat, origin_lng
    FROM public.campgrounds AS c
    WHERE c.id = seed_park_a;
  ELSE
    SELECT public.ST_Y(c.location::geometry), public.ST_X(c.location::geometry)
    INTO origin_lat, origin_lng
    FROM public.campgrounds AS c
    WHERE c.active
      AND c.location IS NOT NULL
    ORDER BY c.id
    LIMIT 1;
  END IF;

  EXECUTE 'RESET ROLE';

  IF origin_lat IS NULL OR origin_lng IS NULL THEN
    origin_lat := 49.28;
    origin_lng := -123.12;
  END IF;

  FOREACH role_name IN ARRAY roles LOOP
    FOREACH sort_key IN ARRAY sort_keys LOOP
      -- Return to session privileges between roles (anon cannot SET ROLE authenticated).
      EXECUTE 'RESET ROLE';

      IF role_name = 'authenticated' THEN
        EXECUTE 'SET LOCAL ROLE authenticated';
        PERFORM set_config('request.jwt.claims', auth_jwt, true);
      ELSE
        EXECUTE 'SET LOCAL ROLE anon';
        PERFORM set_config('request.jwt.claims', anon_jwt, true);
      END IF;

      -- List RPC has no 'distance' whitelist entry; sort_key='distance' falls
      -- back to 'name' inside search_campgrounds. Still called so the fallback
      -- path is exercised (app maps geo-off distance → name before RPC).

      BEGIN
        SELECT count(*) INTO list_n
        FROM public.search_campgrounds(
          sort_key := sort_key,
          result_limit := 1
        );
      EXCEPTION
        WHEN OTHERS THEN
          GET STACKED DIAGNOSTICS
            err_state = RETURNED_SQLSTATE,
            err_msg = MESSAGE_TEXT,
            err_detail = PG_EXCEPTION_DETAIL;
          RAISE EXCEPTION
            'search_campgrounds failed as % sort_key=% sqlstate=%: % (detail: %)',
            role_name,
            sort_key,
            err_state,
            err_msg,
            coalesce(err_detail, '');
      END;

      BEGIN
        SELECT count(*) INTO list_n_f
        FROM public.search_campgrounds(
          sort_key := sort_key,
          result_limit := 1,
          guest_count := 2,
          p_adults := 2,
          p_child_ages := ARRAY[4, 9]::smallint[],
          p_pets := 1,
          check_in := smoke_check_in,
          check_out := smoke_check_out,
          require_amps := ARRAY[30]::smallint[],
          max_price := 1000
        );
      EXCEPTION
        WHEN OTHERS THEN
          GET STACKED DIAGNOSTICS
            err_state = RETURNED_SQLSTATE,
            err_msg = MESSAGE_TEXT,
            err_detail = PG_EXCEPTION_DETAIL;
          RAISE EXCEPTION
            'search_campgrounds (filtered) failed as % sort_key=% sqlstate=%: % (detail: %)',
            role_name,
            sort_key,
            err_state,
            err_msg,
            coalesce(err_detail, '');
      END;

      BEGIN
        SELECT count(*) INTO near_n
        FROM public.search_campgrounds_near(
          lat := origin_lat,
          lng := origin_lng,
          radius_m := radius_m,
          sort_key := sort_key,
          result_limit := 1
        );
      EXCEPTION
        WHEN OTHERS THEN
          GET STACKED DIAGNOSTICS
            err_state = RETURNED_SQLSTATE,
            err_msg = MESSAGE_TEXT,
            err_detail = PG_EXCEPTION_DETAIL;
          RAISE EXCEPTION
            'search_campgrounds_near failed as % sort_key=% sqlstate=%: % (detail: %)',
            role_name,
            sort_key,
            err_state,
            err_msg,
            coalesce(err_detail, '');
      END;

      BEGIN
        SELECT count(*) INTO near_n_f
        FROM public.search_campgrounds_near(
          lat := origin_lat,
          lng := origin_lng,
          radius_m := radius_m,
          sort_key := sort_key,
          result_limit := 1,
          guest_count := 2,
          p_adults := 2,
          p_child_ages := ARRAY[4, 9]::smallint[],
          p_pets := 1,
          check_in := smoke_check_in,
          check_out := smoke_check_out,
          require_amps := ARRAY[30]::smallint[],
          max_price := 1000
        );
      EXCEPTION
        WHEN OTHERS THEN
          GET STACKED DIAGNOSTICS
            err_state = RETURNED_SQLSTATE,
            err_msg = MESSAGE_TEXT,
            err_detail = PG_EXCEPTION_DETAIL;
          RAISE EXCEPTION
            'search_campgrounds_near (filtered) failed as % sort_key=% sqlstate=%: % (detail: %)',
            role_name,
            sort_key,
            err_state,
            err_msg,
            coalesce(err_detail, '');
      END;

      IF expect_rows THEN
        IF list_n = 0 THEN
          RAISE EXCEPTION
            'expected list_n > 0 as % sort_key=% (active catalog exists)',
            role_name,
            sort_key;
        END IF;
        IF near_n = 0 THEN
          RAISE EXCEPTION
            'expected near_n > 0 as % sort_key=% origin=(%,%) radius_m=%',
            role_name,
            sort_key,
            origin_lat,
            origin_lng,
            radius_m;
        END IF;
        -- Filtered calls may return 0 (no site matches) — still must not error.
      END IF;

      RAISE NOTICE
        'ok role=% sort_key=% list_n=% near_n=% list_n_f=% near_n_f=% origin=(%,%)',
        role_name, sort_key, list_n, near_n, list_n_f, near_n_f,
        origin_lat, origin_lng;
    END LOOP;

    -- #129 fixture hardening: order + rating path (local seed parks only).
    IF fixture_seeded THEN
      -- List RPC: one pass (no distance tiebreak).
      FOR i IN 1 .. cardinality(order_sorts) LOOP
        assert_sort := order_sorts[i];
        expect_name := order_expect[i];
        BEGIN
          SELECT s.name INTO got_name
          FROM public.search_campgrounds(
            sort_key := assert_sort,
            result_limit := 1
          ) AS s;
        EXCEPTION
          WHEN OTHERS THEN
            GET STACKED DIAGNOSTICS
              err_state = RETURNED_SQLSTATE,
              err_msg = MESSAGE_TEXT,
              err_detail = PG_EXCEPTION_DETAIL;
            RAISE EXCEPTION
              'fixture list order assert failed as % sort_key=% sqlstate=%: % (detail: %)',
              role_name,
              assert_sort,
              err_state,
              err_msg,
              coalesce(err_detail, '');
        END;
        IF got_name IS DISTINCT FROM expect_name THEN
          RAISE EXCEPTION
            'expected list first=% as % sort_key=%, got %',
            expect_name,
            role_name,
            assert_sort,
            got_name;
        END IF;
      END LOOP;

      -- Near RPC: both seed origins so distance fallback cannot hide a broken
      -- sort CASE (Smoke Test–first expectations fail when origin is Alpha).
      FOREACH near_origin_id IN ARRAY near_origin_ids LOOP
        SELECT public.ST_Y(c.location::geometry), public.ST_X(c.location::geometry)
        INTO near_lat, near_lng
        FROM public.campgrounds AS c
        WHERE c.id = near_origin_id;

        FOR i IN 1 .. cardinality(order_sorts) LOOP
          assert_sort := order_sorts[i];
          expect_name := order_expect[i];
          BEGIN
            SELECT s.name INTO got_name
            FROM public.search_campgrounds_near(
              lat := near_lat,
              lng := near_lng,
              radius_m := radius_m,
              sort_key := assert_sort,
              result_limit := 1
            ) AS s;
          EXCEPTION
            WHEN OTHERS THEN
              GET STACKED DIAGNOSTICS
                err_state = RETURNED_SQLSTATE,
                err_msg = MESSAGE_TEXT,
                err_detail = PG_EXCEPTION_DETAIL;
              RAISE EXCEPTION
                'fixture near order assert failed as % origin=% sort_key=% sqlstate=%: % (detail: %)',
                role_name,
                near_origin_id,
                assert_sort,
                err_state,
                err_msg,
                coalesce(err_detail, '');
          END;
          IF got_name IS DISTINCT FROM expect_name THEN
            RAISE EXCEPTION
              'expected near first=% as % origin=% sort_key=%, got %',
              expect_name,
              role_name,
              near_origin_id,
              assert_sort,
              got_name;
          END IF;
        END LOOP;

        BEGIN
          SELECT s.name, s.average_rating
          INTO got_name, got_rating
          FROM public.search_campgrounds_near(
            lat := near_lat,
            lng := near_lng,
            radius_m := radius_m,
            sort_key := 'rating',
            result_limit := 1
          ) AS s;
        EXCEPTION
          WHEN OTHERS THEN
            GET STACKED DIAGNOSTICS
              err_state = RETURNED_SQLSTATE,
              err_msg = MESSAGE_TEXT,
              err_detail = PG_EXCEPTION_DETAIL;
            RAISE EXCEPTION
              'fixture near rating assert failed as % origin=% sqlstate=%: % (detail: %)',
              role_name,
              near_origin_id,
              err_state,
              err_msg,
              coalesce(err_detail, '');
        END;
        IF got_name IS DISTINCT FROM 'Smoke Test Park' OR got_rating IS NULL THEN
          RAISE EXCEPTION
            'expected near rating-sort first=Smoke Test Park (non-null) as % origin=%, got name=% rating=%',
            role_name,
            near_origin_id,
            got_name,
            got_rating;
        END IF;
      END LOOP;

      -- List rating: review on Smoke Test (last by name) ≠ name ASC (Alpha).
      BEGIN
        SELECT s.name, s.average_rating
        INTO got_name, got_rating
        FROM public.search_campgrounds(
          sort_key := 'rating',
          result_limit := 1
        ) AS s;
      EXCEPTION
        WHEN OTHERS THEN
          GET STACKED DIAGNOSTICS
            err_state = RETURNED_SQLSTATE,
            err_msg = MESSAGE_TEXT,
            err_detail = PG_EXCEPTION_DETAIL;
          RAISE EXCEPTION
            'fixture list rating assert failed as % sqlstate=%: % (detail: %)',
            role_name,
            err_state,
            err_msg,
            coalesce(err_detail, '');
      END;

      IF got_name IS DISTINCT FROM 'Smoke Test Park' THEN
        RAISE EXCEPTION
          'expected list rating-sort first=Smoke Test Park as %, got %',
          role_name,
          got_name;
      END IF;
      IF got_name IS NOT DISTINCT FROM order_expect[1] THEN
        RAISE EXCEPTION
          'list rating-sort top must differ from name ASC (%) as %',
          order_expect[1],
          role_name;
      END IF;
      IF got_rating IS NULL THEN
        RAISE EXCEPTION
          'expected non-null average_rating on list sort_key=rating as %',
          role_name;
      END IF;

      RAISE NOTICE
        'ok fixture order/rating role=% (list + near×2 origins)',
        role_name;
    END IF;
  END LOOP;

  EXECUTE 'RESET ROLE';

  -- #165: omitted/zero pets keep prior prices; p_pets > 0 filters and prices.
  IF fixture_seeded THEN
    DECLARE
      baseline_smoke numeric;
      baseline_alpha numeric;
      zero_smoke numeric;
      pet_smoke numeric;
      pet_alpha_n bigint;
      capped_n bigint;
      amenity_id uuid;
      category_id integer;
    BEGIN
      SELECT s.min_price_per_night INTO baseline_smoke
      FROM public.search_campgrounds(
        result_limit := 10,
        check_in := smoke_check_in,
        check_out := smoke_check_out
      ) AS s
      WHERE s.id = seed_park_a;
      SELECT s.min_price_per_night INTO baseline_alpha
      FROM public.search_campgrounds(result_limit := 10) AS s
      WHERE s.id = seed_park_b;
      SELECT s.min_price_per_night INTO zero_smoke
      FROM public.search_campgrounds(
        result_limit := 10,
        p_pets := 0,
        check_in := smoke_check_in,
        check_out := smoke_check_out
      ) AS s
      WHERE s.id = seed_park_a;
      IF baseline_smoke IS NULL OR zero_smoke IS DISTINCT FROM baseline_smoke THEN
        RAISE EXCEPTION
          'p_pets omitted or zero must keep the prior min price (omitted=% zero=%)',
          baseline_smoke, zero_smoke;
      END IF;

      SELECT c.id INTO category_id FROM public.amenity_categories AS c ORDER BY c.id LIMIT 1;
      INSERT INTO public.amenities (code, category_id)
      VALUES ('PET FRIENDLY', category_id)
      ON CONFLICT (code) DO NOTHING;
      SELECT a.id INTO amenity_id
      FROM public.amenities AS a
      WHERE public.amenity_code_canonical_key(a.code) = 'PET_FRIENDLY'
      LIMIT 1;

      UPDATE public.campgrounds
      SET pet_fee_amount = 10, pet_fee_mode = 'per_night'
      WHERE id = seed_park_a;
      INSERT INTO public.campground_amenities (campground_id, amenity_id)
      VALUES (seed_park_a, amenity_id)
      ON CONFLICT DO NOTHING;
      UPDATE public.sites SET max_pets = 2 WHERE campground_id = seed_park_a;

      SELECT s.min_price_per_night INTO pet_smoke
      FROM public.search_campgrounds(
        result_limit := 10,
        p_pets := 1,
        check_in := smoke_check_in,
        check_out := smoke_check_out
      ) AS s
      WHERE s.id = seed_park_a;
      IF pet_smoke IS DISTINCT FROM (baseline_smoke + 10) THEN
        RAISE EXCEPTION
          'p_pets=1 must add the per-night pet fee (baseline=% got=%)',
          baseline_smoke, pet_smoke;
      END IF;

      SELECT count(*) INTO pet_alpha_n
      FROM public.search_campgrounds(result_limit := 10, p_pets := 1) AS s
      WHERE s.id = seed_park_b;
      IF pet_alpha_n <> 0 THEN
        RAISE EXCEPTION 'non pet-friendly park must drop out when p_pets > 0';
      END IF;

      UPDATE public.sites SET max_pets = 0 WHERE campground_id = seed_park_a;
      SELECT count(*) INTO capped_n
      FROM public.search_campgrounds(result_limit := 10, p_pets := 1) AS s
      WHERE s.id = seed_park_a;
      IF capped_n <> 0 THEN
        RAISE EXCEPTION 'max_pets=0 must hide the site when p_pets > 0';
      END IF;

      -- p_pets > 20 must keep the pet filter, not fall back to a no-pets search.
      UPDATE public.sites SET max_pets = 2 WHERE campground_id = seed_park_a;
      SELECT count(*) INTO capped_n
      FROM public.search_campgrounds(result_limit := 10, p_pets := 22) AS s
      WHERE s.id IN (seed_park_a, seed_park_b);
      IF capped_n <> 0 THEN
        RAISE EXCEPTION
          'p_pets > 20 must still apply pet-friendly and max_pets filters, got % parks',
          capped_n;
      END IF;

      -- Near RPC uses the same pet filter and fee.
      UPDATE public.sites SET max_pets = 2 WHERE campground_id = seed_park_a;
      SELECT public.ST_Y(c.location::geometry), public.ST_X(c.location::geometry)
      INTO near_lat, near_lng
      FROM public.campgrounds AS c
      WHERE c.id = seed_park_a;
      SELECT s.min_price_per_night INTO pet_smoke
      FROM public.search_campgrounds_near(
        lat := near_lat,
        lng := near_lng,
        radius_m := radius_m,
        result_limit := 10,
        p_pets := 1,
        check_in := smoke_check_in,
        check_out := smoke_check_out
      ) AS s
      WHERE s.id = seed_park_a;
      IF pet_smoke IS DISTINCT FROM (baseline_smoke + 10) THEN
        RAISE EXCEPTION
          'near p_pets=1 must add the per-night pet fee (baseline=% got=%)',
          baseline_smoke, pet_smoke;
      END IF;

      RAISE NOTICE
        'ok pet search omitted=% zero=% pets=% alpha_without_pets baseline=%',
        baseline_smoke, zero_smoke, pet_smoke, baseline_alpha;
    END;
  END IF;
END;
$smoke$;

ROLLBACK;

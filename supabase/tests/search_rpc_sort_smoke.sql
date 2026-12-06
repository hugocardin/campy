-- Search RPC sort-key smoke (#107 / #129).
--
-- Calls public.search_campgrounds (list) and public.search_campgrounds_near once
-- per CAMPGROUND_SORT_KEYS entry as anon and as authenticated — unfiltered and
-- with a representative filter bag (guest_count / dates / amps / max_price) so
-- guest_count_norm and related branches actually run.
-- Catches missing columns / EXECUTE grants / security_invoker RLS regressions
-- (e.g. the near-RPC guest_count_norm break that shipped without CI signal).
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
  -- Match search_campgrounds_near clamp: least(greatest(radius_raw, 0), 200000).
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
  name_asc text;
  name_desc text;
  rating_avg numeric;
  -- Fixed UUIDs from supabase/tests/fixtures/search-rpc-smoke/05_seed.sql
  seed_park_a uuid := '11111111-1111-4111-8111-111111111111';
  seed_park_b uuid := '44444444-4444-4444-8444-444444444444';
BEGIN
  IF cardinality(sort_keys) IS NULL OR cardinality(sort_keys) = 0 THEN
    RAISE EXCEPTION 'sort_keys must be non-empty';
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

  SELECT public.ST_Y(c.location::geometry), public.ST_X(c.location::geometry)
  INTO origin_lat, origin_lng
  FROM public.campgrounds AS c
  WHERE c.active
    AND c.location IS NOT NULL
  LIMIT 1;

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

    -- #129 fixture hardening: order + non-null rating (local seed parks only).
    IF fixture_seeded THEN
      BEGIN
        SELECT s.name INTO name_asc
        FROM public.search_campgrounds(
          sort_key := 'name',
          result_limit := 1
        ) AS s;
        SELECT s.name INTO name_desc
        FROM public.search_campgrounds(
          sort_key := 'name-desc',
          result_limit := 1
        ) AS s;
        SELECT s.average_rating INTO rating_avg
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
            'fixture order/rating asserts failed as % sqlstate=%: % (detail: %)',
            role_name,
            err_state,
            err_msg,
            coalesce(err_detail, '');
      END;

      IF name_asc IS DISTINCT FROM 'Alpha Smoke Park' THEN
        RAISE EXCEPTION
          'expected name ASC first=Alpha Smoke Park as %, got %',
          role_name,
          name_asc;
      END IF;
      IF name_desc IS DISTINCT FROM 'Smoke Test Park' THEN
        RAISE EXCEPTION
          'expected name-desc first=Smoke Test Park as %, got %',
          role_name,
          name_desc;
      END IF;
      IF rating_avg IS NULL THEN
        RAISE EXCEPTION
          'expected non-null average_rating on sort_key=rating as % (seeded review)',
          role_name;
      END IF;

      RAISE NOTICE
        'ok fixture order/rating role=% name_asc=% name_desc=% rating_avg=%',
        role_name, name_asc, name_desc, rating_avg;
    END IF;
  END LOOP;

  EXECUTE 'RESET ROLE';
END;
$smoke$;

ROLLBACK;

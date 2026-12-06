-- Search RPC sort-key smoke (#107).
--
-- Calls public.search_campgrounds (list) and public.search_campgrounds_near once
-- per CAMPGROUND_SORT_KEYS entry as anon and as authenticated.
-- Catches missing columns / EXECUTE grants / security_invoker RLS regressions
-- (e.g. the near-RPC guest_count_norm break that shipped without CI signal).
--
-- Keep sort_keys below in sync with lib/campground-search.ts CAMPGROUND_SORT_KEYS.
-- scripts/search-rpc-sort-smoke.sh enforces that before running this file.
--
-- Run via: npm run test:search-rpc-smoke
-- (or: scripts/search-rpc-sort-smoke.sh — needs DATABASE_URL or local supabase).
-- Prefer a transaction so SET LOCAL ROLE does not stick.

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
  jwt_claims text := json_build_object(
    'sub', '00000000-0000-4000-8000-000000000107',
    'role', 'authenticated'
  )::text;
BEGIN
  FOREACH role_name IN ARRAY roles LOOP
    FOREACH sort_key IN ARRAY sort_keys LOOP
      -- Return to session privileges between roles (anon cannot SET ROLE authenticated).
      EXECUTE 'RESET ROLE';

      IF role_name = 'authenticated' THEN
        EXECUTE 'SET LOCAL ROLE authenticated';
        PERFORM set_config('request.jwt.claims', jwt_claims, true);
      ELSE
        EXECUTE 'SET LOCAL ROLE anon';
        PERFORM set_config('request.jwt.claims', '', true);
      END IF;

      BEGIN
        SELECT count(*) INTO list_n
        FROM public.search_campgrounds(
          sort_key := sort_key,
          result_limit := 1
        );
      EXCEPTION
        WHEN OTHERS THEN
          RAISE EXCEPTION
            'search_campgrounds failed as % sort_key=%: %',
            role_name,
            sort_key,
            SQLERRM;
      END;

      BEGIN
        SELECT count(*) INTO near_n
        FROM public.search_campgrounds_near(
          lat := 49.28,
          lng := -123.12,
          radius_m := 500000,
          sort_key := sort_key,
          result_limit := 1
        );
      EXCEPTION
        WHEN OTHERS THEN
          RAISE EXCEPTION
            'search_campgrounds_near failed as % sort_key=%: %',
            role_name,
            sort_key,
            SQLERRM;
      END;

      RAISE NOTICE 'ok role=% sort_key=% list_n=% near_n=%',
        role_name, sort_key, list_n, near_n;
    END LOOP;
  END LOOP;

  EXECUTE 'RESET ROLE';
END;
$smoke$;

ROLLBACK;

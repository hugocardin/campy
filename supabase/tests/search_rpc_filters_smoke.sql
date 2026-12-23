-- Search RPC filter smoke (#167 slice 3).
--
-- Happy and bad paths for search helpers and both search RPCs that
-- search_rpc_sort_smoke.sql does not already assert: empty and invalid
-- filters, date-range availability, site-type buckets, unknown sort
-- fallback, and invalid near-search origins.
--
-- Sort-key coverage stays in search_rpc_sort_smoke.sql (#107).
-- Seeds extra site types inside one transaction, then ROLLBACKs.
--
-- Run via: npm run test:sql-smoke  (= sequential *_smoke.sql on the local fixture)
-- Do not run against the shared/live Supabase project.

BEGIN;

DO $smoke$
DECLARE
  v_owner uuid := 'a1670003-0000-4000-8000-000000000001';
  v_guest uuid := 'a1670003-0000-4000-8000-000000000002';
  v_park_rv uuid := 'a1670003-0000-4000-8000-000000000010';
  v_park_tent uuid := 'a1670003-0000-4000-8000-000000000011';
  v_park_cabin uuid := 'a1670003-0000-4000-8000-000000000012';
  v_park_mix uuid := 'a1670003-0000-4000-8000-000000000013';
  v_park_us uuid := 'a1670003-0000-4000-8000-000000000014';
  v_site_rv uuid := 'a1670003-0000-4000-8000-000000000021';
  v_site_tent uuid := 'a1670003-0000-4000-8000-000000000022';
  v_site_cabin uuid := 'a1670003-0000-4000-8000-000000000023';
  v_site_mix uuid := 'a1670003-0000-4000-8000-000000000024';
  v_booking uuid := 'a1670003-0000-4000-8000-000000000031';

  v_owner_role_id integer;
  v_user_role_id integer;
  v_confirmed_id integer;
  v_rv_type integer;
  v_tent_type integer;
  v_cabin_type integer;
  v_mix_type integer;

  anon_jwt text := json_build_object('role', 'anon')::text;
  v_in date := (timezone('utc', now()))::date + 10;
  v_out date := (timezone('utc', now()))::date + 12;
  v_n bigint;
  v_name text;
  v_types text[];
  v_has_filters boolean;
  v_check_in date;
  v_check_out date;
  v_guest_norm integer;
  v_price numeric;
  v_driveway text;
  v_min_rig numeric;
  v_stay_kind text;
  near_lat double precision;
  near_lng double precision;
  err_state text;
  err_msg text;
BEGIN
  SELECT ur.id INTO v_owner_role_id FROM public.user_roles AS ur WHERE ur.code = 'owner';
  SELECT ur.id INTO v_user_role_id FROM public.user_roles AS ur WHERE ur.code = 'user';
  SELECT bs.id INTO v_confirmed_id FROM public.booking_statuses AS bs WHERE bs.name = 'confirmed';
  SELECT st.id INTO v_rv_type FROM public.site_types AS st WHERE st.code = 'RV';
  SELECT st.id INTO v_tent_type FROM public.site_types AS st WHERE st.code = 'TENT';
  SELECT st.id INTO v_cabin_type FROM public.site_types AS st WHERE st.code = 'LODGING';
  SELECT st.id INTO v_mix_type FROM public.site_types AS st WHERE st.code = 'RV_AND_TENT';

  IF v_owner_role_id IS NULL OR v_user_role_id IS NULL THEN
    RAISE EXCEPTION 'user_roles missing owner/user';
  END IF;
  IF v_confirmed_id IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing confirmed';
  END IF;
  IF v_rv_type IS NULL OR v_tent_type IS NULL OR v_cabin_type IS NULL OR v_mix_type IS NULL THEN
    RAISE EXCEPTION 'site_types missing RV/TENT/LODGING/RV_AND_TENT';
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO auth.users (id, email) VALUES
    (v_owner, 'search-filters-smoke-owner@example.com'),
    (v_guest, 'search-filters-smoke-guest@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_owner, v_owner_role_id, 'Search Filters Smoke Owner', 'search-filters-smoke-owner@example.com'),
    (v_guest, v_user_role_id, 'Search Filters Smoke Guest', 'search-filters-smoke-guest@example.com')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        deleted_at = NULL;

  INSERT INTO public.campgrounds (
    id, owner_id, name, city, province, country, location, active,
    currency, commission_type_id, commission_value
  ) VALUES
    (
      v_park_rv, v_owner, 'Filter RV Park', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.18, 49.73), 4326)::public.geography,
      true, 'CAD', 1, 0
    ),
    (
      v_park_tent, v_owner, 'Filter Tent Park', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.19, 49.74), 4326)::public.geography,
      true, 'CAD', 1, 0
    ),
    (
      v_park_cabin, v_owner, 'Filter Cabin Park', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.20, 49.75), 4326)::public.geography,
      true, 'CAD', 1, 0
    ),
    (
      v_park_mix, v_owner, 'Filter Mix Park', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.21, 49.76), 4326)::public.geography,
      true, 'CAD', 1, 0
    ),
    (
      v_park_us, v_owner, 'Filter US Park', 'Ashford', 'WA', 'US',
      public.ST_SetSRID(public.ST_MakePoint(-121.79, 46.77), 4326)::public.geography,
      true, 'USD', 1, 0
    )
  ON CONFLICT (id) DO UPDATE
    SET owner_id = EXCLUDED.owner_id,
        country = EXCLUDED.country,
        province = EXCLUDED.province,
        active = true;

  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length
  ) VALUES
    (v_site_rv, v_park_rv, 'FR-RV', v_rv_type, 40, '{}'::jsonb, 4, 'BACK_IN', 40),
    (v_site_tent, v_park_tent, 'FR-TENT', v_tent_type, 25, '{}'::jsonb, 4, 'BACK_IN', NULL),
    (v_site_cabin, v_park_cabin, 'FR-CABIN', v_cabin_type, 80, '{}'::jsonb, 4, NULL, NULL),
    (v_site_mix, v_park_mix, 'FR-MIX', v_mix_type, 50, '{}'::jsonb, 4, 'PULL_THROUGH', 35)
  ON CONFLICT (id) DO UPDATE
    SET campground_id = EXCLUDED.campground_id,
        site_type_id = EXCLUDED.site_type_id,
        price_per_night_base = EXCLUDED.price_per_night_base;

  -- -------------------------------------------------------------------------
  -- Helper: empty and invalid filters.
  -- -------------------------------------------------------------------------
  SELECT n.site_types_filter, n.has_site_filters, n.check_in_norm, n.check_out_norm, n.guest_count_norm
  INTO v_types, v_has_filters, v_check_in, v_check_out, v_guest_norm
  FROM public.normalize_campground_site_filter_params(
    NULL, false, false, NULL, NULL, NULL,
    ARRAY[]::text[], NULL, NULL, NULL, NULL
  ) AS n;
  IF v_types IS DISTINCT FROM ARRAY[]::text[] OR v_has_filters IS TRUE THEN
    RAISE EXCEPTION 'empty site types must stay unfiltered, got % / %', v_types, v_has_filters;
  END IF;

  SELECT n.site_types_filter, n.has_site_filters
  INTO v_types, v_has_filters
  FROM public.normalize_campground_site_filter_params(
    NULL, false, false, NULL, NULL, NULL,
    ARRAY['YURT', 'bad code']::text[], NULL, NULL, NULL, NULL
  ) AS n;
  IF v_types IS NOT NULL OR v_has_filters IS NOT TRUE THEN
    RAISE EXCEPTION 'unknown site types must fail closed, got % / %', v_types, v_has_filters;
  END IF;

  SELECT n.site_types_filter
  INTO v_types
  FROM public.normalize_campground_site_filter_params(
    NULL, false, false, NULL, NULL, NULL,
    ARRAY[
      'RV','TENT','LODGING','RV_AND_TENT','A','B','C','D','E','F',
      'G','H','I','J','K','L','M'
    ]::text[],
    NULL, NULL, NULL, NULL
  ) AS n;
  IF v_types IS DISTINCT FROM ARRAY[]::text[] THEN
    RAISE EXCEPTION 'site type lists longer than 16 must disable the filter, got %', v_types;
  END IF;

  SELECT n.site_types_filter
  INTO v_types
  FROM public.normalize_campground_site_filter_params(
    NULL, false, false, NULL, NULL, NULL,
    ARRAY['rv', ' TENT ']::text[], NULL, NULL, NULL, NULL
  ) AS n;
  IF v_types IS DISTINCT FROM ARRAY['RV', 'TENT']::text[] THEN
    RAISE EXCEPTION 'site types must normalize case and trim, got %', v_types;
  END IF;

  SELECT n.check_in_norm, n.check_out_norm, n.has_site_filters
  INTO v_check_in, v_check_out, v_has_filters
  FROM public.normalize_campground_site_filter_params(
    NULL, false, false, NULL, NULL, NULL,
    NULL, NULL, v_in, NULL, NULL
  ) AS n;
  IF v_check_in IS DISTINCT FROM DATE '2000-01-01'
     OR v_check_out IS DISTINCT FROM DATE '2000-01-01'
     OR v_has_filters IS NOT TRUE THEN
    RAISE EXCEPTION 'incomplete dates must fail closed, got % / % / %',
      v_check_in, v_check_out, v_has_filters;
  END IF;

  SELECT n.check_in_norm, n.check_out_norm
  INTO v_check_in, v_check_out
  FROM public.normalize_campground_site_filter_params(
    NULL, false, false, NULL, NULL, NULL,
    NULL, NULL, v_out, v_in, NULL
  ) AS n;
  IF v_check_in IS DISTINCT FROM DATE '2000-01-01'
     OR v_check_out IS DISTINCT FROM DATE '2000-01-01' THEN
    RAISE EXCEPTION 'inverted dates must fail closed, got % / %', v_check_in, v_check_out;
  END IF;

  SELECT n.check_in_norm, n.check_out_norm
  INTO v_check_in, v_check_out
  FROM public.normalize_campground_site_filter_params(
    NULL, false, false, NULL, NULL, NULL,
    NULL, NULL, v_in, v_in + 91, NULL
  ) AS n;
  IF v_check_in IS DISTINCT FROM DATE '2000-01-01'
     OR v_check_out IS DISTINCT FROM DATE '2000-01-01' THEN
    RAISE EXCEPTION 'stays longer than booking_max_nights must fail closed, got % / %',
      v_check_in, v_check_out;
  END IF;

  SELECT n.guest_count_norm, n.has_site_filters
  INTO v_guest_norm, v_has_filters
  FROM public.normalize_campground_site_filter_params(
    NULL, false, false, NULL, NULL, NULL,
    NULL, NULL, NULL, NULL, 0
  ) AS n;
  IF v_guest_norm IS NOT NULL THEN
    RAISE EXCEPTION 'guest_count 0 must be ignored, got %', v_guest_norm;
  END IF;

  SELECT n.driveway_filter, n.min_rig, n.stay_kind_norm, n.max_price_norm, n.has_site_filters
  INTO v_driveway, v_min_rig, v_stay_kind, v_price, v_has_filters
  FROM public.normalize_campground_site_filter_params(
    NULL, false, false, 'SIDEWAYS', -4, 'glamping',
    NULL, 0, NULL, NULL, NULL
  ) AS n;
  IF v_driveway IS NOT NULL
     OR v_min_rig IS NOT NULL
     OR v_stay_kind IS NOT NULL
     OR v_price IS NOT NULL
     OR v_has_filters IS NOT FALSE THEN
    RAISE EXCEPTION
      'invalid driveway, rig, stay kind, and max_price must be ignored, got % / % / % / % / %',
      v_driveway, v_min_rig, v_stay_kind, v_price, v_has_filters;
  END IF;
  RAISE NOTICE 'ok helper empty/invalid filters and date sentinels';

  -- -------------------------------------------------------------------------
  -- Search RPCs as anon: buckets, dates, unknown sort, invalid near origin.
  -- -------------------------------------------------------------------------
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);

  SELECT count(*) INTO v_n
  FROM public.search_campgrounds(
    result_limit := 20,
    require_site_types := ARRAY[]::text[]
  ) AS s
  WHERE s.id IN (v_park_rv, v_park_tent, v_park_cabin, v_park_mix);
  IF v_n IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION 'empty site-type filter must keep all seeded parks, got %', v_n;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.search_campgrounds(
    result_limit := 20,
    require_site_types := ARRAY['RV', 'RV_AND_TENT']::text[]
  ) AS s
  WHERE s.id IN (v_park_rv, v_park_tent, v_park_cabin, v_park_mix);
  IF v_n IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'RV bucket codes must match RV and RV_AND_TENT parks, got %', v_n;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.search_campgrounds(
    result_limit := 20,
    require_site_types := ARRAY['TENT', 'RV_AND_TENT']::text[]
  ) AS s
  WHERE s.id = v_park_mix;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Tent bucket codes must keep an RV_AND_TENT park';
  END IF;

  SELECT count(*) INTO v_n
  FROM public.search_campgrounds(
    result_limit := 20,
    require_site_types := ARRAY['LODGING']::text[]
  ) AS s
  WHERE s.id IN (v_park_rv, v_park_tent, v_park_cabin, v_park_mix);
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Cabin bucket must keep only the lodging park, got %', v_n;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.search_campgrounds(
    result_limit := 20,
    stay_kind := 'lodging'
  ) AS s
  WHERE s.id IN (v_park_rv, v_park_tent, v_park_cabin, v_park_mix);
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'stay_kind lodging must keep only the cabin park, got %', v_n;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.search_campgrounds(
    result_limit := 20,
    require_site_types := ARRAY['YURT']::text[]
  ) AS s
  WHERE s.id IN (v_park_rv, v_park_tent, v_park_cabin, v_park_mix);
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'unknown site types must match no parks, got %', v_n;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.search_campgrounds(
    result_limit := 20,
    check_in := v_in,
    check_out := NULL
  ) AS s
  WHERE s.id IN (v_park_rv, v_park_tent, v_park_cabin, v_park_mix);
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'incomplete date filter must return no parks, got %', v_n;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.search_campgrounds(
    result_limit := 20,
    check_in := v_in,
    check_out := v_in
  ) AS s
  WHERE s.id IN (v_park_rv, v_park_tent, v_park_cabin, v_park_mix);
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'zero-night date filter must return no parks, got %', v_n;
  END IF;

  SELECT s.name INTO v_name
  FROM public.search_campgrounds(
    sort_key := 'not-a-sort',
    result_limit := 1
  ) AS s;
  IF v_name IS DISTINCT FROM 'Alpha Smoke Park' THEN
    RAISE EXCEPTION 'unknown list sort_key must fall back to name, got %', v_name;
  END IF;
  RAISE NOTICE 'ok list buckets, invalid dates, unknown sort fallback';

  SELECT public.ST_Y(c.location::geometry), public.ST_X(c.location::geometry)
  INTO near_lat, near_lng
  FROM public.campgrounds AS c
  WHERE c.id = v_park_rv;

  SELECT count(*) INTO v_n
  FROM public.search_campgrounds_near(
    lat := near_lat,
    lng := near_lng,
    radius_m := 50000,
    result_limit := 20,
    require_site_types := ARRAY['LODGING']::text[]
  ) AS s
  WHERE s.id IN (v_park_rv, v_park_tent, v_park_cabin, v_park_mix);
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'near Cabin bucket must keep only the lodging park, got %', v_n;
  END IF;

  BEGIN
    SELECT count(*) INTO v_n
    FROM public.search_campgrounds_near(
      lat := 'NaN'::double precision,
      lng := near_lng,
      radius_m := 50000,
      result_limit := 5
    );
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      RAISE EXCEPTION 'near NaN origin must not error, got % / %', err_state, err_msg;
  END;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'near NaN origin must return no rows, got %', v_n;
  END IF;
  RAISE NOTICE 'ok near cabin bucket and NaN origin';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id, guest_count
  ) VALUES (
    v_booking, v_guest, v_site_rv, v_in, v_out, 80.00, v_confirmed_id, 2
  );

  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);

  SELECT count(*) INTO v_n
  FROM public.search_campgrounds(
    result_limit := 20,
    check_in := v_in,
    check_out := v_out
  ) AS s
  WHERE s.id = v_park_rv;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'booked date range must hide the occupied RV park, got %', v_n;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.search_campgrounds(
    result_limit := 20,
    check_in := v_out,
    check_out := v_out + 2
  ) AS s
  WHERE s.id = v_park_rv;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'half-open adjacent stay must keep the RV park available, got %', v_n;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.search_campgrounds_near(
    lat := near_lat,
    lng := near_lng,
    radius_m := 50000,
    result_limit := 20,
    check_in := v_in,
    check_out := v_out
  ) AS s
  WHERE s.id = v_park_rv;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'near booked date range must hide the occupied RV park, got %', v_n;
  END IF;

  -- Country filter runs in SQL before LIMIT. A US park must survive a low
  -- result_limit even when Canadian parks sort ahead of it by name.
  SELECT count(*) INTO v_n
  FROM public.search_campgrounds(
    result_limit := 1,
    sort_key := 'name',
    filter_country := 'US'
  ) AS s
  WHERE s.id = v_park_us;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'list country filter must return the US park before LIMIT, got %', v_n;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.search_campgrounds(
    result_limit := 20,
    filter_country := 'Canada'
  ) AS s
  WHERE s.id IN (v_park_rv, v_park_us);
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'list country alias Canada must keep the CA park only, got %', v_n;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.search_campgrounds(
    result_limit := 20,
    filter_country := 'ZZ'
  ) AS s
  WHERE s.id IN (v_park_rv, v_park_tent, v_park_cabin, v_park_mix, v_park_us);
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'unknown list country must match no parks, got %', v_n;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.search_campgrounds_near(
    lat := near_lat,
    lng := near_lng,
    radius_m := 1000000,
    result_limit := 1,
    sort_key := 'name',
    filter_country := 'US'
  ) AS s
  WHERE s.id = v_park_us;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'near country filter must return the US park before LIMIT, got %', v_n;
  END IF;

  RAISE NOTICE
    'search RPC filters smoke passed (helpers, buckets, dates, sort fallback, near origin, country)';
END;
$smoke$;

ROLLBACK;

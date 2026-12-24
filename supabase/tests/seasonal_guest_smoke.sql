-- Seasonal camping SQL smoke (#193 slice 2).
--
-- Guest seasonal search, nightly quote exclusion, direct self-booking, and
-- conflict rejection when a site is taken or has an overlapping nightly stay.
-- Seeds rows inside one transaction, then ROLLBACKs.
--
-- Run via: npm run test:sql-smoke
-- Do not run against the shared/live Supabase project.

BEGIN;

DO $smoke$
DECLARE
  v_owner uuid := 'a1932001-0000-4000-8000-000000000001';
  v_guest uuid := 'a1932001-0000-4000-8000-000000000002';
  v_guest_b uuid := 'a1932001-0000-4000-8000-000000000003';
  v_park uuid := 'a1932001-0000-4000-8000-000000000010';
  v_full_park uuid := 'a1932001-0000-4000-8000-000000000011';
  v_night_park uuid := 'a1932001-0000-4000-8000-000000000012';
  v_site_seasonal uuid := 'a1932001-0000-4000-8000-000000000021';
  v_site_both uuid := 'a1932001-0000-4000-8000-000000000022';
  v_site_nightly uuid := 'a1932001-0000-4000-8000-000000000023';
  v_site_full uuid := 'a1932001-0000-4000-8000-000000000024';
  v_site_plain uuid := 'a1932001-0000-4000-8000-000000000025';
  v_season uuid := 'a1932001-0000-4000-8000-000000000031';
  v_season_full uuid := 'a1932001-0000-4000-8000-000000000032';

  v_owner_role integer;
  v_user_role integer;
  v_site_type integer;
  v_confirmed integer;
  v_start date := ((timezone('utc', now()))::date + 40);
  v_end date := ((timezone('utc', now()))::date + 40 + 120);

  owner_jwt text;
  guest_jwt text;
  guest_b_jwt text;

  v_count integer;
  v_rate numeric;
  v_quote numeric;
  v_min numeric;
  v_booking uuid;
  v_status text;
  v_stay text;
  v_season_id uuid;
  v_check_in date;
  v_check_out date;
  v_total numeric;
  v_hold timestamptz;
  err_state text;
BEGIN
  SELECT id INTO v_owner_role FROM public.user_roles WHERE code = 'owner';
  SELECT id INTO v_user_role FROM public.user_roles WHERE code = 'user';
  SELECT id INTO v_site_type FROM public.site_types WHERE code = 'RV' LIMIT 1;
  SELECT id INTO v_confirmed FROM public.booking_statuses WHERE name = 'confirmed';

  IF v_owner_role IS NULL OR v_user_role IS NULL OR v_site_type IS NULL
     OR v_confirmed IS NULL THEN
    RAISE EXCEPTION 'seasonal guest smoke missing lookup rows';
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO auth.users (id, email) VALUES
    (v_owner, 'seasonal-guest-owner@example.com'),
    (v_guest, 'seasonal-guest@example.com'),
    (v_guest_b, 'seasonal-guest-b@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_owner, v_owner_role, 'Seasonal Guest Owner', 'seasonal-guest-owner@example.com'),
    (v_guest, v_user_role, 'Seasonal Guest', 'seasonal-guest@example.com'),
    (v_guest_b, v_user_role, 'Seasonal Guest B', 'seasonal-guest-b@example.com')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id, deleted_at = NULL;

  INSERT INTO public.campgrounds (
    id, owner_id, name, city, province, country, location, active,
    currency, commission_type_id, commission_value, timezone
  ) VALUES
    (
      v_park, v_owner, 'Seasonal Guest Park', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.16, 49.71), 4326)::public.geography,
      true, 'CAD', 1, 0, 'America/Vancouver'
    ),
    (
      v_full_park, v_owner, 'Seasonal Guest Full Park', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.17, 49.72), 4326)::public.geography,
      true, 'CAD', 1, 0, 'America/Vancouver'
    ),
    (
      v_night_park, v_owner, 'Seasonal Guest Night Park', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.18, 49.73), 4326)::public.geography,
      true, 'CAD', 1, 0, 'America/Vancouver'
    );

  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, stay_mode
  ) VALUES
    (v_site_seasonal, v_park, 'SG-ONLY', v_site_type, 40, '{}'::jsonb, 4, 'BACK_IN', 40, 'seasonal'),
    (v_site_both, v_park, 'SG-BOTH', v_site_type, 55, '{}'::jsonb, 4, 'BACK_IN', 40, 'both'),
    (v_site_nightly, v_park, 'SG-NIGHT', v_site_type, 70, '{}'::jsonb, 4, 'BACK_IN', 40, 'nightly'),
    (v_site_full, v_full_park, 'SG-FULL', v_site_type, 40, '{}'::jsonb, 4, 'BACK_IN', 40, 'seasonal'),
    (v_site_plain, v_night_park, 'SG-PLAIN', v_site_type, 45, '{}'::jsonb, 4, 'BACK_IN', 40, 'nightly');

  owner_jwt := json_build_object('sub', v_owner::text, 'role', 'authenticated')::text;
  guest_jwt := json_build_object('sub', v_guest::text, 'role', 'authenticated')::text;
  guest_b_jwt := json_build_object('sub', v_guest_b::text, 'role', 'authenticated')::text;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);

  INSERT INTO public.campground_seasons (
    id, campground_id, name, start_date, end_date, active
  ) VALUES
    (v_season, v_park, 'Guest Summer', v_start, v_end, true),
    (v_season_full, v_full_park, 'Full Summer', v_start, v_end, true);

  INSERT INTO public.campground_season_site_type_rates (season_id, site_type_id, amount)
  VALUES (v_season, v_site_type, 2600), (v_season_full, v_site_type, 1800);

  -- Occupy the only seasonal site on the full park.
  EXECUTE 'RESET ROLE';
  INSERT INTO public.bookings (
    user_id, site_id, check_in, check_out, total_price, status_id,
    stay_type, season_id, guest_count
  ) VALUES (
    v_guest, v_site_full, v_start, v_end + 1, 1800,
    v_confirmed, 'seasonal', v_season_full, 2
  );

  INSERT INTO public.campground_age_bands (
    campground_id, code, age_range, nightly_amount, counts_toward_capacity
  ) VALUES
    (v_park, 'infant', int4range(0, 6, '[)'), 0, false),
    (v_park, 'child', int4range(6, 16, '[)'), 8, true);

  -- Seasonal search returns the park with an available seasonal site, rate, and dates.
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', '', true);

  SELECT count(*), min(seasonal_rate), min(season_start), min(season_end)
    INTO v_count, v_rate, v_check_in, v_check_out
  FROM public.search_seasonal_campgrounds()
  WHERE id = v_park;
  IF v_count <> 1 OR v_rate IS DISTINCT FROM 2600 THEN
    RAISE EXCEPTION 'seasonal search want one park at 2600, got % / %', v_count, v_rate;
  END IF;
  IF v_check_in IS DISTINCT FROM v_start OR v_check_out IS DISTINCT FROM v_end THEN
    RAISE EXCEPTION 'seasonal search dates want % to %, got % to %',
      v_start, v_end, v_check_in, v_check_out;
  END IF;

  SELECT count(*) INTO v_count
  FROM public.search_seasonal_campgrounds_near(49.71, -123.16, 50000)
  WHERE id = v_park;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'seasonal near search want the nearby park, got %', v_count;
  END IF;

  SELECT count(*) INTO v_count
  FROM public.search_seasonal_campgrounds_near(43.65, -79.38, 10000)
  WHERE id = v_park;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'seasonal near search must drop parks outside the radius, got %', v_count;
  END IF;

  SELECT count(*) INTO v_count
  FROM public.search_seasonal_campgrounds(
    p_adults => 2,
    p_child_ages => ARRAY[1, 1, 1]::smallint[]
  )
  WHERE id = v_park;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'non-counting infants must not hide a seasonal park, got %', v_count;
  END IF;

  SELECT count(*) INTO v_count
  FROM public.search_seasonal_campgrounds()
  WHERE id = v_full_park;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'fully booked seasonal park must be hidden, got %', v_count;
  END IF;

  SELECT count(*) INTO v_count
  FROM public.search_seasonal_campgrounds()
  WHERE id = v_night_park;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'nightly-only park must be hidden from seasonal search, got %', v_count;
  END IF;

  -- Nightly quote skips a seasonal-only site and still prices a nightly site.
  v_quote := public.quote_nightly_site(v_site_seasonal, v_start + 2, v_start + 4, 2);
  IF v_quote IS NOT NULL THEN
    RAISE EXCEPTION 'seasonal-only site must not receive a nightly quote, got %', v_quote;
  END IF;
  v_quote := public.quote_nightly_site(v_site_nightly, v_start + 2, v_start + 4, 2);
  IF v_quote IS NULL OR v_quote <= 0 THEN
    RAISE EXCEPTION 'nightly site quote missing, got %', v_quote;
  END IF;

  v_min := public.campground_matching_site_min_price(
    v_park, ARRAY[]::smallint[], ARRAY[]::text[], NULL, NULL, NULL
  );
  -- Both (55) and nightly (70) remain; seasonal-only 40 must not win.
  IF v_min IS DISTINCT FROM 55 THEN
    RAISE EXCEPTION 'nightly min price must ignore seasonal-only site, got %', v_min;
  END IF;

  SELECT count(*) INTO v_count
  FROM public.list_guest_campground_seasonal(v_park)
  WHERE site_id = v_site_seasonal AND available AND seasonal_rate = 2600;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'guest seasonal view missing available seasonal site';
  END IF;

  -- Direct self-book creates a pending seasonal hold at the season-total rate.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);

  SELECT id, status_name, check_in, check_out, total_price, hold_expires_at
    INTO v_booking, v_status, v_check_in, v_check_out, v_total, v_hold
  FROM public.create_seasonal_booking(v_site_seasonal, v_season, 2);

  IF v_booking IS NULL OR v_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'seasonal self-book want pending, got %', v_status;
  END IF;
  IF v_check_in IS DISTINCT FROM v_start OR v_check_out IS DISTINCT FROM (v_end + 1) THEN
    RAISE EXCEPTION 'seasonal hold dates want % / %, got % / %',
      v_start, v_end + 1, v_check_in, v_check_out;
  END IF;
  IF v_total IS DISTINCT FROM 2600 THEN
    RAISE EXCEPTION 'seasonal hold total want 2600, got %', v_total;
  END IF;
  IF v_hold IS NULL OR v_hold <= now() THEN
    RAISE EXCEPTION 'seasonal hold missing expiry';
  END IF;

  EXECUTE 'RESET ROLE';
  SELECT stay_type, season_id INTO v_stay, v_season_id
  FROM public.bookings WHERE id = v_booking;
  IF v_stay IS DISTINCT FROM 'seasonal' OR v_season_id IS DISTINCT FROM v_season THEN
    RAISE EXCEPTION 'seasonal hold stay_type/season_id mismatch';
  END IF;

  -- A second guest cannot take the held site.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_b_jwt, true);
  BEGIN
    PERFORM public.create_seasonal_booking(v_site_seasonal, v_season, 2);
    RAISE EXCEPTION 'taken seasonal site must reject a second self-book';
  EXCEPTION
    WHEN exclusion_violation THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE;
      IF err_state IS DISTINCT FROM '23P01' THEN
        RAISE EXCEPTION 'taken site want 23P01, got %', err_state;
      END IF;
  END;

  -- An overlapping nightly stay on a both-site blocks seasonal self-book.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  PERFORM public.create_booking(v_site_both, v_start + 5, v_start + 8, NULL, 2);

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_b_jwt, true);
  BEGIN
    PERFORM public.create_seasonal_booking(v_site_both, v_season, 2);
    RAISE EXCEPTION 'overlapping nightly booking must block seasonal self-book';
  EXCEPTION
    WHEN exclusion_violation THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE;
      IF err_state IS DISTINCT FROM '23P01' THEN
        RAISE EXCEPTION 'nightly overlap want 23P01, got %', err_state;
      END IF;
  END;

  RAISE NOTICE 'seasonal_guest_smoke passed';
END;
$smoke$;

ROLLBACK;

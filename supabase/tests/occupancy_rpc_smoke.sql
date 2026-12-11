-- Occupancy RPC smoke (#143 follow-up from #146).
--
-- Seeds a park_ops-owned park inside one transaction, calls
-- public.campground_occupancy_by_site as the live owner (JWT + SET LOCAL ROLE
-- authenticated), and asserts:
--   1) site created mid-range → lifetime-clamped capacity
--   2) site created after range → capacity 0, occupancy_rate NULL
--   3) weekend-priced stay crossing the range edge → weighted revenue
--      (not even pro-rate)
--   4) grace-day booking (check-in = created_at UTC date − 1) counts
--   5) edge stay longer than booking_max_nights() → even-pro-rate fallback
-- Also: anon / non-owner → park_ops required; EXECUTE grant shape.
--
-- Run via: npm run test:occupancy-rpc-smoke  (= --local PostGIS fixture)
-- Live opt-in: DATABASE_URL=… ./scripts/occupancy-rpc-smoke.sh --live
--   (writable URL — local supabase status or postgres; not search_smoke)
-- Prefer a transaction so SET LOCAL ROLE / seed rows do not stick.

BEGIN;

DO $smoke$
DECLARE
  -- Fixed half-open window: 30 calendar nights.
  v_from date := DATE '2026-06-01';
  v_to date := DATE '2026-07-01';

  v_owner uuid := 'a1430001-0000-4000-8000-000000000001';
  v_guest uuid := 'a1430001-0000-4000-8000-000000000002';
  v_stranger uuid := 'a1430001-0000-4000-8000-000000000003';
  v_park uuid := 'a1430001-0000-4000-8000-000000000010';

  v_site_mid uuid := 'a1430001-0000-4000-8000-000000000021';
  v_site_after uuid := 'a1430001-0000-4000-8000-000000000022';
  v_site_grace uuid := 'a1430001-0000-4000-8000-000000000023';
  v_site_edge uuid := 'a1430001-0000-4000-8000-000000000024';
  v_site_fall uuid := 'a1430001-0000-4000-8000-000000000025';

  v_owner_role_id integer;
  v_user_role_id integer;
  v_confirmed_id integer;
  v_site_type_id integer;

  owner_jwt text;
  stranger_jwt text;
  anon_jwt text := json_build_object('role', 'anon')::text;

  r record;
  got_cap integer;
  got_rate numeric;
  got_booked integer;
  got_rev numeric;

  -- Edge weekend stay: Fri 2026-05-29 .. Wed 2026-06-03 (5 nights).
  -- base 100 + weekend.amount 200 → 200+200+100+100+100 = 700.
  -- Overlap with [Jun 1, Jul 1): Jun 1–2 = 200. Even pro-rate would be 280.
  v_edge_total numeric := 700.00;
  v_edge_expect numeric := 200.00;
  v_edge_even numeric := 280.00;

  -- Fallback stay: 131 nights (> booking_max_nights()=90), overlap 30 nights.
  v_fall_total numeric := 1310.00;
  v_fall_expect numeric := 300.00;

  err_state text;
  err_msg text;
BEGIN
  SELECT ur.id INTO v_owner_role_id
  FROM public.user_roles AS ur
  WHERE ur.code = 'owner';
  SELECT ur.id INTO v_user_role_id
  FROM public.user_roles AS ur
  WHERE ur.code = 'user';
  SELECT bs.id INTO v_confirmed_id
  FROM public.booking_statuses AS bs
  WHERE bs.name = 'confirmed';
  SELECT st.id INTO v_site_type_id
  FROM public.site_types AS st
  WHERE st.code = 'RV'
  LIMIT 1;

  IF v_owner_role_id IS NULL OR v_user_role_id IS NULL THEN
    RAISE EXCEPTION 'user_roles missing owner/user (fixture/lookups required)';
  END IF;
  IF v_confirmed_id IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing confirmed';
  END IF;
  IF v_site_type_id IS NULL THEN
    RAISE EXCEPTION 'site_types missing RV';
  END IF;

  -- ------------------------------------------------------------------
  -- Seed as table owner (RESET ROLE). All rows roll back with this txn.
  -- ------------------------------------------------------------------
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO auth.users (id, email) VALUES
    (v_owner, 'occupancy-smoke-owner@example.com'),
    (v_guest, 'occupancy-smoke-guest@example.com'),
    (v_stranger, 'occupancy-smoke-stranger@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_owner, v_owner_role_id, 'Occupancy Smoke Owner', 'occupancy-smoke-owner@example.com'),
    (v_guest, v_user_role_id, 'Occupancy Smoke Guest', 'occupancy-smoke-guest@example.com'),
    (v_stranger, v_user_role_id, 'Occupancy Smoke Stranger', 'occupancy-smoke-stranger@example.com')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        deleted_at = NULL;

  INSERT INTO public.campgrounds (
    id, owner_id, name, city, province, country, location, active,
    currency, commission_type_id, commission_value
  ) VALUES (
    v_park,
    v_owner,
    'Occupancy Smoke Park',
    'Squamish',
    'BC',
    'CA',
    public.ST_SetSRID(public.ST_MakePoint(-123.15, 49.70), 4326)::public.geography,
    true,
    'CAD',
    1,
    0
  )
  ON CONFLICT (id) DO UPDATE
    SET owner_id = EXCLUDED.owner_id,
        active = true;

  -- Mid-range create: capacity from (UTC date − 1) = 2026-06-14 → 17 nights.
  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, created_at
  ) VALUES (
    v_site_mid, v_park, 'Occ-Mid', v_site_type_id, 40,
    '{}'::jsonb, 4, 'BACK_IN', 40, TIMESTAMPTZ '2026-06-15 12:00:00+00'
  )
  ON CONFLICT (id) DO UPDATE
    SET created_at = EXCLUDED.created_at,
        price_per_night_base = EXCLUDED.price_per_night_base,
        pricing_rules = EXCLUDED.pricing_rules,
        driveway_type = EXCLUDED.driveway_type,
        max_rig_length = EXCLUDED.max_rig_length;

  -- After range: capacity 0.
  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, created_at
  ) VALUES (
    v_site_after, v_park, 'Occ-After', v_site_type_id, 40,
    '{}'::jsonb, 4, 'BACK_IN', 40, TIMESTAMPTZ '2026-07-15 00:00:00+00'
  )
  ON CONFLICT (id) DO UPDATE
    SET created_at = EXCLUDED.created_at,
        driveway_type = EXCLUDED.driveway_type,
        max_rig_length = EXCLUDED.max_rig_length;

  -- Grace site: created 2026-06-10 UTC → capacity includes 2026-06-09.
  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, created_at
  ) VALUES (
    v_site_grace, v_park, 'Occ-Grace', v_site_type_id, 50,
    '{}'::jsonb, 4, 'BACK_IN', 40, TIMESTAMPTZ '2026-06-10 18:00:00+00'
  )
  ON CONFLICT (id) DO UPDATE
    SET created_at = EXCLUDED.created_at,
        price_per_night_base = EXCLUDED.price_per_night_base,
        driveway_type = EXCLUDED.driveway_type,
        max_rig_length = EXCLUDED.max_rig_length;

  -- Weekend edge site.
  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, created_at
  ) VALUES (
    v_site_edge, v_park, 'Occ-Edge', v_site_type_id, 100,
    '{"weekend":{"amount":200}}'::jsonb, 4, 'PULL_THROUGH', 45,
    TIMESTAMPTZ '2026-01-01 00:00:00+00'
  )
  ON CONFLICT (id) DO UPDATE
    SET created_at = EXCLUDED.created_at,
        price_per_night_base = EXCLUDED.price_per_night_base,
        pricing_rules = EXCLUDED.pricing_rules,
        driveway_type = EXCLUDED.driveway_type,
        max_rig_length = EXCLUDED.max_rig_length;

  -- Fallback site (long stay).
  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, created_at
  ) VALUES (
    v_site_fall, v_park, 'Occ-Fall', v_site_type_id, 10,
    '{}'::jsonb, 4, 'BACK_IN', 40, TIMESTAMPTZ '2026-01-01 00:00:00+00'
  )
  ON CONFLICT (id) DO UPDATE
    SET created_at = EXCLUDED.created_at,
        price_per_night_base = EXCLUDED.price_per_night_base,
        driveway_type = EXCLUDED.driveway_type,
        max_rig_length = EXCLUDED.max_rig_length;

  -- Grace-day booking: check-in on created_at UTC date − 1.
  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id, guest_count
  ) VALUES (
    'a1430001-0000-4000-8000-000000000031',
    v_guest, v_site_grace,
    DATE '2026-06-09', DATE '2026-06-10',
    50.00, v_confirmed_id, 2
  )
  ON CONFLICT (id) DO UPDATE
    SET check_in = EXCLUDED.check_in,
        check_out = EXCLUDED.check_out,
        total_price = EXCLUDED.total_price,
        status_id = EXCLUDED.status_id;

  -- Weekend edge-crossing stay.
  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id, guest_count
  ) VALUES (
    'a1430001-0000-4000-8000-000000000032',
    v_guest, v_site_edge,
    DATE '2026-05-29', DATE '2026-06-03',
    v_edge_total, v_confirmed_id, 2
  )
  ON CONFLICT (id) DO UPDATE
    SET check_in = EXCLUDED.check_in,
        check_out = EXCLUDED.check_out,
        total_price = EXCLUDED.total_price,
        status_id = EXCLUDED.status_id;

  -- Fallback: stay longer than booking_max_nights(), crosses range edge.
  IF (DATE '2026-07-10' - DATE '2026-03-01') <= public.booking_max_nights() THEN
    RAISE EXCEPTION 'fallback fixture must exceed booking_max_nights()';
  END IF;

  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id, guest_count
  ) VALUES (
    'a1430001-0000-4000-8000-000000000033',
    v_guest, v_site_fall,
    DATE '2026-03-01', DATE '2026-07-10',
    v_fall_total, v_confirmed_id, 2
  )
  ON CONFLICT (id) DO UPDATE
    SET check_in = EXCLUDED.check_in,
        check_out = EXCLUDED.check_out,
        total_price = EXCLUDED.total_price,
        status_id = EXCLUDED.status_id;

  -- Sanity: helpers price the edge stay; fallback stay is NULL.
  IF public.site_stay_total_price(
       100, '{"weekend":{"amount":200}}'::jsonb,
       DATE '2026-05-29', DATE '2026-06-03', 2
     ) IS DISTINCT FROM 700.00 THEN
    RAISE EXCEPTION 'edge stay_total helper drift (want 700)';
  END IF;
  IF public.site_stay_total_price(
       10, '{}'::jsonb,
       DATE '2026-03-01', DATE '2026-07-10', 2
     ) IS NOT NULL THEN
    RAISE EXCEPTION 'fallback stay_total should be NULL (> booking_max_nights)';
  END IF;

  owner_jwt := json_build_object(
    'sub', v_owner::text,
    'role', 'authenticated'
  )::text;
  stranger_jwt := json_build_object(
    'sub', v_stranger::text,
    'role', 'authenticated'
  )::text;

  -- ------------------------------------------------------------------
  -- Grants: authenticated EXECUTE; anon must not.
  -- ------------------------------------------------------------------
  IF NOT has_function_privilege(
       'authenticated',
       'public.campground_occupancy_by_site(uuid,date,date)',
       'execute'
     ) THEN
    RAISE EXCEPTION 'authenticated missing EXECUTE on campground_occupancy_by_site';
  END IF;
  IF has_function_privilege(
       'anon',
       'public.campground_occupancy_by_site(uuid,date,date)',
       'execute'
     ) THEN
    RAISE EXCEPTION 'anon must not have EXECUTE on campground_occupancy_by_site';
  END IF;

  -- ------------------------------------------------------------------
  -- Auth denial: stranger (live user, not owner/support).
  -- ------------------------------------------------------------------
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', stranger_jwt, true);

  BEGIN
    PERFORM * FROM public.campground_occupancy_by_site(v_park, v_from, v_to);
    RAISE EXCEPTION 'stranger should be denied park_ops';
  EXCEPTION
    WHEN insufficient_privilege THEN
      GET STACKED DIAGNOSTICS err_msg = MESSAGE_TEXT;
      IF err_msg IS DISTINCT FROM 'park_ops required' THEN
        RAISE EXCEPTION 'stranger denial msg want park_ops required, got %', err_msg;
      END IF;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state = '42501' AND err_msg = 'park_ops required' THEN
        NULL; -- ok
      ELSE
        RAISE EXCEPTION 'stranger denial unexpected % / %', err_state, err_msg;
      END IF;
  END;

  -- ------------------------------------------------------------------
  -- Owner JWT: run assertions.
  -- ------------------------------------------------------------------
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);

  IF NOT public.can_manage_campground(v_park) THEN
    RAISE EXCEPTION 'owner JWT failed can_manage_campground';
  END IF;

  -- (1) Mid-range capacity clamp: 2026-07-01 − 2026-06-14 = 17.
  SELECT o.capacity_site_nights, o.occupancy_rate
  INTO got_cap, got_rate
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_mid;

  IF got_cap IS DISTINCT FROM 17 THEN
    RAISE EXCEPTION 'mid-range capacity want 17 got %', got_cap;
  END IF;
  IF got_rate IS NULL THEN
    RAISE EXCEPTION 'mid-range occupancy_rate should be non-null (cap>0)';
  END IF;
  RAISE NOTICE 'ok mid-range capacity=% rate=%', got_cap, got_rate;

  -- (2) After-range: capacity 0 → NULL rate.
  SELECT o.capacity_site_nights, o.occupancy_rate, o.booked_site_nights
  INTO got_cap, got_rate, got_booked
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_after;

  IF got_cap IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'after-range capacity want 0 got %', got_cap;
  END IF;
  IF got_rate IS NOT NULL THEN
    RAISE EXCEPTION 'after-range occupancy_rate want NULL got %', got_rate;
  END IF;
  RAISE NOTICE 'ok after-range capacity=0 rate=NULL';

  -- (3) Weekend edge weighting ≠ even pro-rate.
  SELECT o.revenue_confirmed, o.booked_site_nights
  INTO got_rev, got_booked
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_edge;

  IF got_booked IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'edge booked nights want 2 got %', got_booked;
  END IF;
  IF got_rev IS DISTINCT FROM v_edge_expect THEN
    RAISE EXCEPTION 'edge revenue want % (weighted) got %', v_edge_expect, got_rev;
  END IF;
  IF got_rev = v_edge_even THEN
    RAISE EXCEPTION 'edge revenue matched even pro-rate % — weighting broken', v_edge_even;
  END IF;
  RAISE NOTICE 'ok edge weekend revenue=% (not even %)', got_rev, v_edge_even;

  -- (4) Grace-day booking counted; capacity includes created−1.
  SELECT o.capacity_site_nights, o.booked_site_nights, o.revenue_confirmed
  INTO got_cap, got_booked, got_rev
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_grace;

  -- created 2026-06-10 → capacity from 2026-06-09 → 2026-07-01 − 2026-06-09 = 22.
  IF got_cap IS DISTINCT FROM 22 THEN
    RAISE EXCEPTION 'grace capacity want 22 got %', got_cap;
  END IF;
  IF got_booked IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'grace booked want 1 got %', got_booked;
  END IF;
  IF got_rev IS DISTINCT FROM 50.00 THEN
    RAISE EXCEPTION 'grace revenue want 50 (fully inside) got %', got_rev;
  END IF;
  RAISE NOTICE 'ok grace-day booked=1 capacity=% revenue=%', got_cap, got_rev;

  -- (5) Fallback even pro-rate when helpers return NULL.
  SELECT o.revenue_confirmed, o.booked_site_nights
  INTO got_rev, got_booked
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_fall;

  IF got_booked IS DISTINCT FROM 30 THEN
    RAISE EXCEPTION 'fallback booked want 30 got %', got_booked;
  END IF;
  IF got_rev IS DISTINCT FROM v_fall_expect THEN
    RAISE EXCEPTION 'fallback revenue want % got %', v_fall_expect, got_rev;
  END IF;
  RAISE NOTICE 'ok fallback revenue=%', got_rev;

  -- Full site set present (5 smoke sites).
  IF (
    SELECT count(*) FROM public.campground_occupancy_by_site(v_park, v_from, v_to)
  ) < 5 THEN
    RAISE EXCEPTION 'expected at least 5 occupancy rows for smoke park';
  END IF;

  -- Anon role cannot EXECUTE (already checked via has_function_privilege);
  -- also confirm JWT-less authenticated without park_ops is denied.
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);
  -- anon JWT as authenticated role still has no auth.uid() → park_ops required.
  BEGIN
    PERFORM * FROM public.campground_occupancy_by_site(v_park, v_from, v_to);
    RAISE EXCEPTION 'uid-less call should be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state = '42501' THEN
        NULL;
      ELSE
        RAISE EXCEPTION 'uid-less denial unexpected % / %', err_state, err_msg;
      END IF;
  END;

  RAISE NOTICE 'occupancy RPC smoke passed (mid/after/edge/grace/fallback + park_ops auth)';
END;
$smoke$;

ROLLBACK;

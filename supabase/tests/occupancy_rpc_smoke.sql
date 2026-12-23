-- Occupancy RPC smoke (#143 follow-up from #146 / #149).
--
-- Seeds a park_ops-owned park inside one transaction, calls
-- public.campground_occupancy_by_site as the live owner (JWT + SET LOCAL ROLE
-- authenticated), and asserts:
--   1) site created mid-range → lifetime-clamped capacity (UTC date, not session TZ)
--   2) after-range boundaries: created p_to+1 → capacity 0 / NULL rate;
--      created = p_to → capacity 1
--   3) weekend-priced stay crossing the range edge → weighted revenue scaled
--      to stored total_price (≠ helper overlap, ≠ even pro-rate)
--   4) grace-day booking (check-in = created_at UTC date − 1); fully-inside
--      stays use stored total_price even when it differs from current pricing
--   5) edge stay longer than booking_max_nights() → even-pro-rate fallback
--   6) pending live vs expired; cancelled ignored; blocks; exact occupancy_rate
--   7) create_booking persists price_base_snapshot + pricing_rules_snapshot
--   8) edge revenue frozen after site base/rules change (snapshot path)
--   9) NULL-snapshot edge row falls back to current site (reweights on change)
--  10) create_booking persists adult_count / child_ages / age_bands_snapshot and
--      occupancy edge revenue keeps snapshotted child fees after bands change
--  11) create_booking persists pet_count / pet_fee_snapshot and occupancy edge
--      revenue keeps snapshotted pet fees after the park edits its fee.
--      Omitted pets keep pet_count 0 and the prior stay total.
--  12) Mixed-age party edge revenue uses the booking age-band snapshot.
--  13) Zero-fee pets keep site-only snapshot revenue after a later fee edit.
--  14) Combined child-age + pet-fee edge revenue stays frozen after a mid-stay
--      site price, band, and pet-fee change. Live park fee and mixed bands are
--      restored first so the later reprice is a real change.
--  15) per_stay pet-fee edge revenue pro-rates the flat stay fee across
--      overlapping nights and stays frozen after the park edits the fee.
-- Also: anon EXECUTE denied; non-owner / soft-deleted owner → park_ops required;
-- support admin allowed; invalid range / unknown park errors.
--
-- Run via: npm run test:occupancy-rpc-smoke  (= --local PostGIS fixture)
-- Live opt-in: OCCUPANCY_RPC_SMOKE_DATABASE_URL=… ./scripts/occupancy-rpc-smoke.sh --live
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
  v_admin uuid := 'a1430001-0000-4000-8000-000000000004';
  v_park uuid := 'a1430001-0000-4000-8000-000000000010';

  v_site_mid uuid := 'a1430001-0000-4000-8000-000000000021';
  v_site_after0 uuid := 'a1430001-0000-4000-8000-000000000022';
  v_site_after1 uuid := 'a1430001-0000-4000-8000-000000000026';
  v_site_grace uuid := 'a1430001-0000-4000-8000-000000000023';
  v_site_edge uuid := 'a1430001-0000-4000-8000-000000000024';
  v_site_fall uuid := 'a1430001-0000-4000-8000-000000000025';
  v_site_holds uuid := 'a1430001-0000-4000-8000-000000000027';
  v_site_create uuid := 'a1430001-0000-4000-8000-000000000028';
  v_site_freeze uuid := 'a1430001-0000-4000-8000-000000000029';
  v_site_nullfb uuid := 'a1430001-0000-4000-8000-00000000002a';
  v_site_child uuid := 'a1430001-0000-4000-8000-00000000002b';
  v_site_pet uuid := 'a1430001-0000-4000-8000-00000000002c';
  v_site_mixed uuid := 'a1430001-0000-4000-8000-00000000002d';
  v_site_zeropet uuid := 'a1430001-0000-4000-8000-00000000002e';
  v_site_combo uuid := 'a1430001-0000-4000-8000-00000000002f';
  v_site_staypet uuid := 'a1430001-0000-4000-8000-000000000030';

  v_owner_role_id integer;
  v_user_role_id integer;
  v_admin_role_id integer;
  v_confirmed_id integer;
  v_pending_id integer;
  v_cancelled_id integer;
  v_site_type_id integer;

  owner_jwt text;
  stranger_jwt text;
  admin_jwt text;

  got_cap integer;
  got_rate numeric;
  got_booked integer;
  got_pending integer;
  got_blocked integer;
  got_rev numeric;
  got_n bigint;
  got_distinct bigint;

  v_create_id uuid;
  v_snap_base numeric;
  v_snap_rules jsonb;
  v_create_in date;
  v_create_out date;
  v_party_id uuid;
  v_adult_count smallint;
  v_child_ages smallint[];
  v_bands_snap jsonb;
  v_child_bands jsonb := jsonb_build_array(
    jsonb_build_object(
      'code', 'child',
      'age_min', 0,
      'age_max', 16,
      'nightly_amount', 10,
      'counts_toward_capacity', true,
      'counts_toward_included', true,
      'sort_order', 1
    )
  );
  -- 1 adult + age-8 child, $10/night child fee, weekend $200, edge stay
  -- 2026-05-29 → 2026-06-02. Nights 210+210+110+110 = 640; in-range night
  -- 2026-06-01 is 110. Flat child fees would keep the weight at 2/3 even if
  -- the snapshot were ignored, so the weekend shape is required.
  v_child_rules jsonb := '{"weekend":{"amount":200}}'::jsonb;
  v_child_edge_total numeric := 640.00;
  v_child_edge_expect numeric := 110.00;
  v_child_live_drift numeric := 120.00;

  -- 2 pets * $5 per_night on the same weekend edge shape as the child stay.
  -- Stay 210+210+110+110 = 640; in-range night 2026-06-01 is 110.
  v_pet_edge_total numeric := 640.00;
  v_pet_edge_expect numeric := 110.00;
  v_pet_booking uuid := 'a1430001-0000-4000-8000-00000000004b';
  v_pet_create_id uuid;
  v_pet_count smallint;
  v_pet_snap jsonb;
  v_amenity_id uuid;
  v_category_id integer;

  v_mixed_bands jsonb := jsonb_build_array(
    jsonb_build_object(
      'code', 'infant',
      'age_min', 0,
      'age_max', 6,
      'nightly_amount', 0,
      'counts_toward_capacity', false,
      'counts_toward_included', false,
      'sort_order', 1
    ),
    jsonb_build_object(
      'code', 'child',
      'age_min', 6,
      'age_max', 16,
      'nightly_amount', 10,
      'counts_toward_capacity', true,
      'counts_toward_included', true,
      'sort_order', 2
    ),
    jsonb_build_object(
      'code', 'teen',
      'age_min', 16,
      'age_max', 18,
      'nightly_amount', 4,
      'counts_toward_capacity', true,
      'counts_toward_included', true,
      'sort_order', 3
    )
  );
  -- 1 adult + ages 3/8/16: infant $0 + child $10 + teen $4.
  -- Weekend edge stay 2026-05-29 → 2026-06-02: 214+214+114+114 = 656;
  -- in-range night 2026-06-01 is 114.
  v_mixed_edge_total numeric := 656.00;
  v_mixed_edge_expect numeric := 114.00;
  -- Zero-fee pets: same weekend site stay, pet amount 0 → 600 / overlap 100.
  v_zeropet_edge_total numeric := 600.00;
  v_zeropet_edge_expect numeric := 100.00;
  -- Combined mixed-age + 1 pet at $5: 219+219+119+119 = 676; overlap 119.
  v_combo_edge_total numeric := 676.00;
  v_combo_edge_expect numeric := 119.00;
  v_combo_live_stay numeric;
  v_combo_live_overlap numeric;
  v_combo_live_drift numeric;
  -- 2 guests, weekend site stay 600, plus 1 pet * $20 per_stay = 620.
  -- In-range night 2026-06-01 is site 100 + round(20 * 1/4, 2) = 105.
  v_staypet_edge_total numeric := 620.00;
  v_staypet_edge_expect numeric := 105.00;

  -- Helper stay total for edge nights = 700; stored total differs (promo).
  -- overlap_priced = 200 → expect 630 * 200/700 = 180; even pro-rate = 252.
  -- Flat $50 reprice of the same stay → overlap 100 / stay 250 → 252.
  v_edge_total numeric := 630.00;
  v_edge_expect numeric := 180.00;
  v_edge_even numeric := 252.00;
  v_edge_helper_overlap numeric := 200.00;
  v_edge_rules jsonb := '{"weekend":{"amount":200}}'::jsonb;
  v_flat_rules jsonb := '{}'::jsonb;

  -- Fully-inside grace: current pricing would be 50; stored total 65.
  v_grace_total numeric := 65.00;

  -- Fallback stay: 131 nights (> booking_max_nights()=90), overlap 30 nights.
  v_fall_total numeric := 1310.00;
  v_fall_expect numeric := 300.00;

  err_state text;
  err_msg text;
  err_detail text;
BEGIN
  SELECT ur.id INTO v_owner_role_id FROM public.user_roles AS ur WHERE ur.code = 'owner';
  SELECT ur.id INTO v_user_role_id FROM public.user_roles AS ur WHERE ur.code = 'user';
  SELECT ur.id INTO v_admin_role_id FROM public.user_roles AS ur WHERE ur.code = 'admin';
  SELECT bs.id INTO v_confirmed_id FROM public.booking_statuses AS bs WHERE bs.name = 'confirmed';
  SELECT bs.id INTO v_pending_id FROM public.booking_statuses AS bs WHERE bs.name = 'pending';
  SELECT bs.id INTO v_cancelled_id FROM public.booking_statuses AS bs WHERE bs.name = 'cancelled';
  SELECT st.id INTO v_site_type_id FROM public.site_types AS st WHERE st.code = 'RV' LIMIT 1;

  IF v_owner_role_id IS NULL OR v_user_role_id IS NULL OR v_admin_role_id IS NULL THEN
    RAISE EXCEPTION 'user_roles missing owner/user/admin';
  END IF;
  IF v_confirmed_id IS NULL OR v_pending_id IS NULL OR v_cancelled_id IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing confirmed/pending/cancelled';
  END IF;
  IF v_site_type_id IS NULL THEN
    RAISE EXCEPTION 'site_types missing RV';
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  -- Force a non-UTC session TZ so capacity must use AT TIME ZONE 'UTC'.
  EXECUTE 'SET LOCAL TimeZone = ''America/Vancouver''';

  INSERT INTO auth.users (id, email) VALUES
    (v_owner, 'occupancy-smoke-owner@example.com'),
    (v_guest, 'occupancy-smoke-guest@example.com'),
    (v_stranger, 'occupancy-smoke-stranger@example.com'),
    (v_admin, 'occupancy-smoke-admin@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_owner, v_owner_role_id, 'Occupancy Smoke Owner', 'occupancy-smoke-owner@example.com'),
    (v_guest, v_user_role_id, 'Occupancy Smoke Guest', 'occupancy-smoke-guest@example.com'),
    (v_stranger, v_user_role_id, 'Occupancy Smoke Stranger', 'occupancy-smoke-stranger@example.com'),
    (v_admin, v_admin_role_id, 'Occupancy Smoke Admin', 'occupancy-smoke-admin@example.com')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        deleted_at = NULL;

  INSERT INTO public.campgrounds (
    id, owner_id, name, city, province, country, location, active,
    currency, commission_type_id, commission_value
  ) VALUES (
    v_park, v_owner, 'Occupancy Smoke Park', 'Squamish', 'BC', 'CA',
    public.ST_SetSRID(public.ST_MakePoint(-123.15, 49.70), 4326)::public.geography,
    true, 'CAD', 1, 0
  )
  ON CONFLICT (id) DO UPDATE
    SET owner_id = EXCLUDED.owner_id,
        active = true,
        pet_fee_amount = 5.00,
        pet_fee_mode = 'per_night';

  UPDATE public.campgrounds
  SET pet_fee_amount = 5.00, pet_fee_mode = 'per_night'
  WHERE id = v_park;

  SELECT c.id INTO v_category_id FROM public.amenity_categories AS c ORDER BY c.id LIMIT 1;
  INSERT INTO public.amenities (code, category_id)
  VALUES ('PET FRIENDLY', v_category_id)
  ON CONFLICT (code) DO NOTHING;
  SELECT a.id INTO v_amenity_id
  FROM public.amenities AS a
  WHERE public.amenity_code_canonical_key(a.code) = 'PET_FRIENDLY'
  LIMIT 1;
  INSERT INTO public.campground_amenities (campground_id, amenity_id)
  VALUES (v_park, v_amenity_id)
  ON CONFLICT DO NOTHING;

  -- Mid-range: 02:00 UTC on Jun 15 → still Jun 14 in America/Vancouver.
  -- UTC date − 1 = Jun 14 → capacity 17. Session-TZ bug would yield 18.
  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, created_at
  ) VALUES (
    v_site_mid, v_park, 'Occ-Mid', v_site_type_id, 40,
    '{}'::jsonb, 4, 'BACK_IN', 40, TIMESTAMPTZ '2026-06-15 02:00:00+00'
  )
  ON CONFLICT (id) DO UPDATE
    SET created_at = EXCLUDED.created_at,
        price_per_night_base = EXCLUDED.price_per_night_base,
        driveway_type = EXCLUDED.driveway_type,
        max_rig_length = EXCLUDED.max_rig_length;

  -- After range (p_to + 1 day): grace day = p_to → capacity 0.
  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, created_at
  ) VALUES (
    v_site_after0, v_park, 'Occ-After0', v_site_type_id, 40,
    '{}'::jsonb, 4, 'BACK_IN', 40, TIMESTAMPTZ '2026-07-02 12:00:00+00'
  )
  ON CONFLICT (id) DO UPDATE
    SET created_at = EXCLUDED.created_at,
        driveway_type = EXCLUDED.driveway_type,
        max_rig_length = EXCLUDED.max_rig_length;

  -- created_at = p_to → grace day = p_to − 1 → capacity 1.
  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, created_at
  ) VALUES (
    v_site_after1, v_park, 'Occ-After1', v_site_type_id, 40,
    '{}'::jsonb, 4, 'BACK_IN', 40, TIMESTAMPTZ '2026-07-01 12:00:00+00'
  )
  ON CONFLICT (id) DO UPDATE
    SET created_at = EXCLUDED.created_at,
        driveway_type = EXCLUDED.driveway_type,
        max_rig_length = EXCLUDED.max_rig_length;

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

  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, created_at
  ) VALUES (
    v_site_holds, v_park, 'Occ-Holds', v_site_type_id, 40,
    '{}'::jsonb, 4, 'BACK_IN', 40, TIMESTAMPTZ '2026-01-01 00:00:00+00'
  )
  ON CONFLICT (id) DO UPDATE
    SET created_at = EXCLUDED.created_at,
        driveway_type = EXCLUDED.driveway_type,
        max_rig_length = EXCLUDED.max_rig_length;

  -- create_booking snapshot persist (future stay; outside occupancy window).
  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, created_at
  ) VALUES (
    v_site_create, v_park, 'Occ-Create', v_site_type_id, 75,
    '{"weekend":{"amount":150}}'::jsonb, 4, 'BACK_IN', 40,
    TIMESTAMPTZ '2026-01-01 00:00:00+00'
  )
  ON CONFLICT (id) DO UPDATE
    SET price_per_night_base = EXCLUDED.price_per_night_base,
        pricing_rules = EXCLUDED.pricing_rules,
        driveway_type = EXCLUDED.driveway_type,
        max_rig_length = EXCLUDED.max_rig_length;

  -- Child-fee edge stay (#162): snapshot must freeze band amounts.
  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, created_at
  ) VALUES (
    v_site_child, v_park, 'Occ-Child', v_site_type_id, 100,
    v_child_rules, 6, 'BACK_IN', 40, TIMESTAMPTZ '2026-01-01 00:00:00+00'
  )
  ON CONFLICT (id) DO UPDATE
    SET price_per_night_base = EXCLUDED.price_per_night_base,
        pricing_rules = EXCLUDED.pricing_rules,
        driveway_type = EXCLUDED.driveway_type,
        max_rig_length = EXCLUDED.max_rig_length;

  -- Pet-fee edge stay (#165): snapshot must freeze the park pet fee.
  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, max_pets, driveway_type, max_rig_length, created_at
  ) VALUES (
    v_site_pet, v_park, 'Occ-Pet', v_site_type_id, 100,
    v_child_rules, 6, 2, 'BACK_IN', 40, TIMESTAMPTZ '2026-01-01 00:00:00+00'
  )
  ON CONFLICT (id) DO UPDATE
    SET price_per_night_base = EXCLUDED.price_per_night_base,
        pricing_rules = EXCLUDED.pricing_rules,
        max_pets = EXCLUDED.max_pets,
        driveway_type = EXCLUDED.driveway_type,
        max_rig_length = EXCLUDED.max_rig_length;

  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, max_pets, driveway_type, max_rig_length, created_at
  ) VALUES
    (
      v_site_mixed, v_park, 'Occ-Mixed', v_site_type_id, 100,
      v_child_rules, 6, 2, 'BACK_IN', 40, TIMESTAMPTZ '2026-01-01 00:00:00+00'
    ),
    (
      v_site_zeropet, v_park, 'Occ-ZeroPet', v_site_type_id, 100,
      v_child_rules, 6, 2, 'BACK_IN', 40, TIMESTAMPTZ '2026-01-01 00:00:00+00'
    ),
    (
      v_site_combo, v_park, 'Occ-Combo', v_site_type_id, 100,
      v_child_rules, 6, 2, 'BACK_IN', 40, TIMESTAMPTZ '2026-01-01 00:00:00+00'
    ),
    (
      v_site_staypet, v_park, 'Occ-StayPet', v_site_type_id, 100,
      v_child_rules, 6, 2, 'BACK_IN', 40, TIMESTAMPTZ '2026-01-01 00:00:00+00'
    )
  ON CONFLICT (id) DO UPDATE
    SET price_per_night_base = EXCLUDED.price_per_night_base,
        pricing_rules = EXCLUDED.pricing_rules,
        max_pets = EXCLUDED.max_pets,
        driveway_type = EXCLUDED.driveway_type,
        max_rig_length = EXCLUDED.max_rig_length;

  -- Snapshot freeze + NULL-fallback siblings (same weekend edge shape as Occ-Edge).
  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, created_at
  ) VALUES (
    v_site_freeze, v_park, 'Occ-Freeze', v_site_type_id, 100,
    v_edge_rules, 4, 'PULL_THROUGH', 45, TIMESTAMPTZ '2026-01-01 00:00:00+00'
  )
  ON CONFLICT (id) DO UPDATE
    SET price_per_night_base = EXCLUDED.price_per_night_base,
        pricing_rules = EXCLUDED.pricing_rules,
        driveway_type = EXCLUDED.driveway_type,
        max_rig_length = EXCLUDED.max_rig_length;

  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, created_at
  ) VALUES (
    v_site_nullfb, v_park, 'Occ-NullFb', v_site_type_id, 100,
    v_edge_rules, 4, 'PULL_THROUGH', 45, TIMESTAMPTZ '2026-01-01 00:00:00+00'
  )
  ON CONFLICT (id) DO UPDATE
    SET price_per_night_base = EXCLUDED.price_per_night_base,
        pricing_rules = EXCLUDED.pricing_rules,
        driveway_type = EXCLUDED.driveway_type,
        max_rig_length = EXCLUDED.max_rig_length;

  -- Grace-day booking fully inside; total ≠ current base pricing.
  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id, guest_count
  ) VALUES (
    'a1430001-0000-4000-8000-000000000031',
    v_guest, v_site_grace,
    DATE '2026-06-09', DATE '2026-06-10',
    v_grace_total, v_confirmed_id, 2
  )
  ON CONFLICT (id) DO UPDATE
    SET check_in = EXCLUDED.check_in,
        check_out = EXCLUDED.check_out,
        total_price = EXCLUDED.total_price,
        status_id = EXCLUDED.status_id;

  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id, guest_count,
    price_base_snapshot, pricing_rules_snapshot
  ) VALUES (
    'a1430001-0000-4000-8000-000000000032',
    v_guest, v_site_edge,
    DATE '2026-05-29', DATE '2026-06-03',
    v_edge_total, v_confirmed_id, 2,
    100.00, v_edge_rules
  )
  ON CONFLICT (id) DO UPDATE
    SET check_in = EXCLUDED.check_in,
        check_out = EXCLUDED.check_out,
        total_price = EXCLUDED.total_price,
        status_id = EXCLUDED.status_id,
        price_base_snapshot = EXCLUDED.price_base_snapshot,
        pricing_rules_snapshot = EXCLUDED.pricing_rules_snapshot;

  -- Freeze path: snapshots set to weekend inputs; site will be flattened later.
  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id, guest_count,
    price_base_snapshot, pricing_rules_snapshot
  ) VALUES (
    'a1430001-0000-4000-8000-000000000038',
    v_guest, v_site_freeze,
    DATE '2026-05-29', DATE '2026-06-03',
    v_edge_total, v_confirmed_id, 2,
    100.00, v_edge_rules
  )
  ON CONFLICT (id) DO UPDATE
    SET check_in = EXCLUDED.check_in,
        check_out = EXCLUDED.check_out,
        total_price = EXCLUDED.total_price,
        status_id = EXCLUDED.status_id,
        price_base_snapshot = EXCLUDED.price_base_snapshot,
        pricing_rules_snapshot = EXCLUDED.pricing_rules_snapshot;

  -- NULL-snapshot fallback: both columns NULL (pair CHECK); reweights with site.
  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id, guest_count,
    price_base_snapshot, pricing_rules_snapshot
  ) VALUES (
    'a1430001-0000-4000-8000-000000000039',
    v_guest, v_site_nullfb,
    DATE '2026-05-29', DATE '2026-06-03',
    v_edge_total, v_confirmed_id, 2,
    NULL, NULL
  )
  ON CONFLICT (id) DO UPDATE
    SET check_in = EXCLUDED.check_in,
        check_out = EXCLUDED.check_out,
        total_price = EXCLUDED.total_price,
        status_id = EXCLUDED.status_id,
        price_base_snapshot = NULL,
        pricing_rules_snapshot = NULL;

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

  -- Live pending hold (trigger stubs hold_expires_at in the future).
  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id, guest_count
  ) VALUES (
    'a1430001-0000-4000-8000-000000000034',
    v_guest, v_site_holds,
    DATE '2026-06-05', DATE '2026-06-07',
    999.00, v_pending_id, 2
  )
  ON CONFLICT (id) DO UPDATE
    SET check_in = EXCLUDED.check_in,
        check_out = EXCLUDED.check_out,
        total_price = EXCLUDED.total_price,
        status_id = EXCLUDED.status_id;

  -- Expired pending: insert then force hold_expires_at into the past.
  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id, guest_count
  ) VALUES (
    'a1430001-0000-4000-8000-000000000035',
    v_guest, v_site_holds,
    DATE '2026-06-10', DATE '2026-06-12',
    888.00, v_pending_id, 2
  )
  ON CONFLICT (id) DO UPDATE
    SET check_in = EXCLUDED.check_in,
        check_out = EXCLUDED.check_out,
        total_price = EXCLUDED.total_price,
        status_id = EXCLUDED.status_id;

  UPDATE public.bookings
  SET hold_expires_at = clock_timestamp() - interval '1 hour'
  WHERE id = 'a1430001-0000-4000-8000-000000000035';

  -- Cancelled overlapping stay: must not count nights or revenue.
  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id, guest_count
  ) VALUES (
    'a1430001-0000-4000-8000-000000000036',
    v_guest, v_site_holds,
    DATE '2026-06-15', DATE '2026-06-18',
    777.00, v_cancelled_id, 2
  )
  ON CONFLICT (id) DO UPDATE
    SET check_in = EXCLUDED.check_in,
        check_out = EXCLUDED.check_out,
        total_price = EXCLUDED.total_price,
        status_id = EXCLUDED.status_id;

  INSERT INTO public.campground_age_bands (
    campground_id, code, age_range, nightly_amount,
    counts_toward_capacity, counts_toward_included, sort_order
  ) VALUES (
    v_park, 'child', int4range(0, 16, '[)'), 10.00, true, true, 1
  )
  ON CONFLICT (campground_id, code) DO UPDATE
    SET age_range = EXCLUDED.age_range,
        nightly_amount = EXCLUDED.nightly_amount;

  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id,
    guest_count, adult_count, child_ages, age_bands_snapshot,
    price_base_snapshot, pricing_rules_snapshot
  ) VALUES (
    'a1430001-0000-4000-8000-00000000003a',
    v_guest, v_site_child,
    DATE '2026-05-29', DATE '2026-06-02',
    v_child_edge_total, v_confirmed_id,
    2, 1, ARRAY[8]::smallint[],
    public.campground_age_bands_snapshot(v_park),
    100.00, v_child_rules
  )
  ON CONFLICT (id) DO UPDATE
    SET check_in = EXCLUDED.check_in,
        check_out = EXCLUDED.check_out,
        total_price = EXCLUDED.total_price,
        status_id = EXCLUDED.status_id,
        guest_count = EXCLUDED.guest_count,
        adult_count = EXCLUDED.adult_count,
        child_ages = EXCLUDED.child_ages,
        age_bands_snapshot = EXCLUDED.age_bands_snapshot,
        price_base_snapshot = EXCLUDED.price_base_snapshot,
        pricing_rules_snapshot = EXCLUDED.pricing_rules_snapshot;

  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id,
    guest_count, pet_count, pet_fee_snapshot,
    price_base_snapshot, pricing_rules_snapshot
  ) VALUES (
    v_pet_booking,
    v_guest, v_site_pet,
    DATE '2026-05-29', DATE '2026-06-02',
    v_pet_edge_total, v_confirmed_id,
    2, 2,
    jsonb_build_object(
      'pet_fee_amount', 5.00,
      'pet_fee_mode', 'per_night',
      'pet_fee_total', 40.00
    ),
    100.00, v_child_rules
  )
  ON CONFLICT (id) DO UPDATE
    SET check_in = EXCLUDED.check_in,
        check_out = EXCLUDED.check_out,
        total_price = EXCLUDED.total_price,
        status_id = EXCLUDED.status_id,
        guest_count = EXCLUDED.guest_count,
        pet_count = EXCLUDED.pet_count,
        pet_fee_snapshot = EXCLUDED.pet_fee_snapshot,
        price_base_snapshot = EXCLUDED.price_base_snapshot,
        pricing_rules_snapshot = EXCLUDED.pricing_rules_snapshot;

  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id,
    guest_count, adult_count, child_ages, age_bands_snapshot,
    price_base_snapshot, pricing_rules_snapshot
  ) VALUES (
    'a1430001-0000-4000-8000-00000000004c',
    v_guest, v_site_mixed,
    DATE '2026-05-29', DATE '2026-06-02',
    v_mixed_edge_total, v_confirmed_id,
    4, 1, ARRAY[3, 8, 16]::smallint[],
    v_mixed_bands,
    100.00, v_child_rules
  )
  ON CONFLICT (id) DO UPDATE
    SET check_in = EXCLUDED.check_in,
        check_out = EXCLUDED.check_out,
        total_price = EXCLUDED.total_price,
        status_id = EXCLUDED.status_id,
        guest_count = EXCLUDED.guest_count,
        adult_count = EXCLUDED.adult_count,
        child_ages = EXCLUDED.child_ages,
        age_bands_snapshot = EXCLUDED.age_bands_snapshot,
        price_base_snapshot = EXCLUDED.price_base_snapshot,
        pricing_rules_snapshot = EXCLUDED.pricing_rules_snapshot;

  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id,
    guest_count, pet_count, pet_fee_snapshot,
    price_base_snapshot, pricing_rules_snapshot
  ) VALUES (
    'a1430001-0000-4000-8000-00000000004d',
    v_guest, v_site_zeropet,
    DATE '2026-05-29', DATE '2026-06-02',
    v_zeropet_edge_total, v_confirmed_id,
    2, 2,
    jsonb_build_object(
      'pet_fee_amount', 0,
      'pet_fee_mode', 'per_night',
      'pet_fee_total', 0
    ),
    100.00, v_child_rules
  )
  ON CONFLICT (id) DO UPDATE
    SET check_in = EXCLUDED.check_in,
        check_out = EXCLUDED.check_out,
        total_price = EXCLUDED.total_price,
        status_id = EXCLUDED.status_id,
        pet_count = EXCLUDED.pet_count,
        pet_fee_snapshot = EXCLUDED.pet_fee_snapshot,
        price_base_snapshot = EXCLUDED.price_base_snapshot,
        pricing_rules_snapshot = EXCLUDED.pricing_rules_snapshot;

  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id,
    guest_count, adult_count, child_ages, age_bands_snapshot,
    pet_count, pet_fee_snapshot,
    price_base_snapshot, pricing_rules_snapshot
  ) VALUES (
    'a1430001-0000-4000-8000-00000000004e',
    v_guest, v_site_combo,
    DATE '2026-05-29', DATE '2026-06-02',
    v_combo_edge_total, v_confirmed_id,
    4, 1, ARRAY[3, 8, 16]::smallint[],
    v_mixed_bands,
    1,
    jsonb_build_object(
      'pet_fee_amount', 5.00,
      'pet_fee_mode', 'per_night',
      'pet_fee_total', 20.00
    ),
    100.00, v_child_rules
  )
  ON CONFLICT (id) DO UPDATE
    SET check_in = EXCLUDED.check_in,
        check_out = EXCLUDED.check_out,
        total_price = EXCLUDED.total_price,
        status_id = EXCLUDED.status_id,
        adult_count = EXCLUDED.adult_count,
        child_ages = EXCLUDED.child_ages,
        age_bands_snapshot = EXCLUDED.age_bands_snapshot,
        pet_count = EXCLUDED.pet_count,
        pet_fee_snapshot = EXCLUDED.pet_fee_snapshot,
        price_base_snapshot = EXCLUDED.price_base_snapshot,
        pricing_rules_snapshot = EXCLUDED.pricing_rules_snapshot;

  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id,
    guest_count, pet_count, pet_fee_snapshot,
    price_base_snapshot, pricing_rules_snapshot
  ) VALUES (
    'a1430001-0000-4000-8000-00000000004f',
    v_guest, v_site_staypet,
    DATE '2026-05-29', DATE '2026-06-02',
    v_staypet_edge_total, v_confirmed_id,
    2, 1,
    jsonb_build_object(
      'pet_fee_amount', 20.00,
      'pet_fee_mode', 'per_stay',
      'pet_fee_total', 20.00
    ),
    100.00, v_child_rules
  )
  ON CONFLICT (id) DO UPDATE
    SET check_in = EXCLUDED.check_in,
        check_out = EXCLUDED.check_out,
        total_price = EXCLUDED.total_price,
        status_id = EXCLUDED.status_id,
        pet_count = EXCLUDED.pet_count,
        pet_fee_snapshot = EXCLUDED.pet_fee_snapshot,
        price_base_snapshot = EXCLUDED.price_base_snapshot,
        pricing_rules_snapshot = EXCLUDED.pricing_rules_snapshot;

  -- Block crossing range edge: May 30 → Jun 3 → 2 blocked nights in range.
  INSERT INTO public.site_availability_blocks (
    id, site_id, starts_on, ends_on, note
  ) VALUES (
    'a1430001-0000-4000-8000-000000000037',
    v_site_holds,
    DATE '2026-05-30', DATE '2026-06-03',
    'occupancy smoke edge block'
  )
  ON CONFLICT (id) DO UPDATE
    SET starts_on = EXCLUDED.starts_on,
        ends_on = EXCLUDED.ends_on;

  IF public.site_stay_total_price(
       100, '{"weekend":{"amount":200}}'::jsonb,
       DATE '2026-05-29', DATE '2026-06-03', 2
     ) IS DISTINCT FROM 700.00 THEN
    RAISE EXCEPTION 'edge stay_total helper drift (want 700)';
  END IF;
  IF public.site_stay_total_price(
       100, '{"weekend":{"amount":200}}'::jsonb,
       DATE '2026-06-01', DATE '2026-06-03', 2
     ) IS DISTINCT FROM v_edge_helper_overlap THEN
    RAISE EXCEPTION 'edge overlap helper drift (want %)', v_edge_helper_overlap;
  END IF;
  IF public.site_stay_total_price(
       10, '{}'::jsonb,
       DATE '2026-03-01', DATE '2026-07-10', 2
     ) IS NOT NULL THEN
    RAISE EXCEPTION 'fallback stay_total should be NULL (> booking_max_nights)';
  END IF;
  IF public.site_stay_total_price(
       100, v_child_rules,
       DATE '2026-05-29', DATE '2026-06-02',
       2, 1, ARRAY[8]::smallint[],
       public.campground_age_bands_snapshot(v_park)
     ) IS DISTINCT FROM v_child_edge_total THEN
    RAISE EXCEPTION 'child-fee stay_total want %', v_child_edge_total;
  END IF;
  IF public.site_stay_total_price(
       100, v_child_rules,
       DATE '2026-06-01', DATE '2026-06-02',
       2, 1, ARRAY[8]::smallint[],
       public.campground_age_bands_snapshot(v_park)
     ) IS DISTINCT FROM v_child_edge_expect THEN
    RAISE EXCEPTION 'child-fee overlap stay_total want %', v_child_edge_expect;
  END IF;
  IF public.site_party_nightly_surcharge(
       '{"perPerson":{"included":4,"amount":0}}'::jsonb,
       NULL, 1, ARRAY[8]::smallint[],
       '[{"age_min":0,"age_max":16,"nightly_amount":10,"counts_toward_included":true}]'::jsonb
     ) IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'included slots ignored when perPerson.amount is 0';
  END IF;
  IF (
    SELECT p.ok
    FROM public.normalize_stay_party(NULL, 2147483647, ARRAY[1]::smallint[]) AS p
  ) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'huge p_adults must return invalid_party';
  END IF;

  owner_jwt := json_build_object('sub', v_owner::text, 'role', 'authenticated')::text;
  stranger_jwt := json_build_object('sub', v_stranger::text, 'role', 'authenticated')::text;
  admin_jwt := json_build_object('sub', v_admin::text, 'role', 'authenticated')::text;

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

  -- Anon role: permission denied for function (REVOKE), not park_ops required.
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  BEGIN
    PERFORM * FROM public.campground_occupancy_by_site(v_park, v_from, v_to);
    RAISE EXCEPTION 'anon role should be denied EXECUTE';
  EXCEPTION
    WHEN insufficient_privilege THEN
      -- insufficient_privilege IS 42501 — must distinguish REVOKE vs park_ops.
      GET STACKED DIAGNOSTICS err_msg = MESSAGE_TEXT;
      IF err_msg = 'park_ops required'
         OR err_msg NOT LIKE 'permission denied for function%' THEN
        RAISE EXCEPTION
          'anon want permission denied for function, got %', err_msg;
      END IF;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      RAISE EXCEPTION 'anon denial unexpected % / %', err_state, err_msg;
  END;

  -- Stranger denied.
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
        NULL;
      ELSE
        RAISE EXCEPTION 'stranger denial unexpected % / %', err_state, err_msg;
      END IF;
  END;

  -- Soft-deleted owner denied even while still owner_id.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.profiles SET deleted_at = now() WHERE id = v_owner;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  BEGIN
    PERFORM * FROM public.campground_occupancy_by_site(v_park, v_from, v_to);
    RAISE EXCEPTION 'soft-deleted owner should be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state = '42501' THEN
        NULL;
      ELSE
        RAISE EXCEPTION 'soft-deleted denial unexpected % / %', err_state, err_msg;
      END IF;
  END;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.profiles SET deleted_at = NULL WHERE id = v_owner;

  -- Support admin can manage any park.
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', admin_jwt, true);
  IF NOT public.can_manage_campground(v_park) THEN
    RAISE EXCEPTION 'support admin JWT failed can_manage_campground';
  END IF;
  PERFORM * FROM public.campground_occupancy_by_site(v_park, v_from, v_to);
  RAISE NOTICE 'ok support admin can call occupancy RPC';

  -- Owner JWT for remaining asserts (TimeZone still America/Vancouver).
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  IF NOT public.can_manage_campground(v_park) THEN
    RAISE EXCEPTION 'owner JWT failed can_manage_campground';
  END IF;

  -- Invalid range / unknown park.
  BEGIN
    PERFORM * FROM public.campground_occupancy_by_site(v_park, v_from, v_from);
    RAISE EXCEPTION 'p_to <= p_from should raise';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE;
      IF err_state IS DISTINCT FROM '22023' THEN
        RAISE EXCEPTION 'invalid range want 22023 got %', err_state;
      END IF;
  END;
  BEGIN
    PERFORM * FROM public.campground_occupancy_by_site(
      v_park, v_from, (v_from + 400)
    );
    RAISE EXCEPTION 'range > 366 should raise';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE;
      IF err_state IS DISTINCT FROM '22023' THEN
        RAISE EXCEPTION 'too-long range want 22023 got %', err_state;
      END IF;
  END;
  -- Unknown park: owner fails auth first (42501). Support admin passes
  -- can_manage_campground then hits campground-not-found (P0002).
  BEGIN
    PERFORM * FROM public.campground_occupancy_by_site(
      'a1430001-0000-4000-8000-000000009999'::uuid, v_from, v_to
    );
    RAISE EXCEPTION 'owner unknown park should raise';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF NOT (err_state = '42501' AND err_msg = 'park_ops required') THEN
        RAISE EXCEPTION 'owner unknown park want park_ops 42501 got % / %',
          err_state, err_msg;
      END IF;
  END;
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', admin_jwt, true);
  BEGIN
    PERFORM * FROM public.campground_occupancy_by_site(
      'a1430001-0000-4000-8000-000000009999'::uuid, v_from, v_to
    );
    RAISE EXCEPTION 'admin unknown park should raise P0002';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE;
      IF err_state IS DISTINCT FROM 'P0002' THEN
        RAISE EXCEPTION 'admin unknown park want P0002 got %', err_state;
      END IF;
  END;
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);

  -- (1) Mid-range capacity + exact rate under America/Vancouver.
  SELECT o.capacity_site_nights, o.occupancy_rate
  INTO got_cap, got_rate
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_mid;
  IF got_cap IS DISTINCT FROM 17 THEN
    RAISE EXCEPTION 'mid-range capacity want 17 got % (UTC clamp / TZ regression?)', got_cap;
  END IF;
  IF got_rate IS DISTINCT FROM 0.0000 THEN
    RAISE EXCEPTION 'mid-range rate want 0.0000 got %', got_rate;
  END IF;
  RAISE NOTICE 'ok mid-range capacity=% rate=%', got_cap, got_rate;

  -- (2a) After-range zero boundary.
  SELECT o.capacity_site_nights, o.occupancy_rate
  INTO got_cap, got_rate
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_after0;
  IF got_cap IS DISTINCT FROM 0 OR got_rate IS NOT NULL THEN
    RAISE EXCEPTION 'after0 want capacity 0 / NULL rate; got % / %', got_cap, got_rate;
  END IF;
  RAISE NOTICE 'ok after0 capacity=0 rate=NULL';

  -- (2b) created_at = p_to → capacity 1, rate 0.
  SELECT o.capacity_site_nights, o.occupancy_rate
  INTO got_cap, got_rate
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_after1;
  IF got_cap IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'after1 capacity want 1 got %', got_cap;
  END IF;
  IF got_rate IS DISTINCT FROM 0.0000 THEN
    RAISE EXCEPTION 'after1 rate want 0.0000 got %', got_rate;
  END IF;
  RAISE NOTICE 'ok after1 capacity=1 rate=0';

  -- (3) Weekend edge: scaled to stored total_price.
  SELECT o.revenue_confirmed, o.booked_site_nights, o.occupancy_rate, o.capacity_site_nights
  INTO got_rev, got_booked, got_rate, got_cap
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_edge;
  IF got_booked IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'edge booked nights want 2 got %', got_booked;
  END IF;
  IF got_cap IS DISTINCT FROM 30 THEN
    RAISE EXCEPTION 'edge capacity want 30 got %', got_cap;
  END IF;
  IF got_rev IS DISTINCT FROM v_edge_expect THEN
    RAISE EXCEPTION 'edge revenue want % (scaled) got %', v_edge_expect, got_rev;
  END IF;
  IF got_rev = v_edge_even OR got_rev = v_edge_helper_overlap THEN
    RAISE EXCEPTION 'edge revenue matched even (%) or unscaled helper (%)',
      v_edge_even, v_edge_helper_overlap;
  END IF;
  IF got_rate IS DISTINCT FROM 0.0667 THEN
    RAISE EXCEPTION 'edge rate want 0.0667 got %', got_rate;
  END IF;
  RAISE NOTICE 'ok edge weekend revenue=% rate=%', got_rev, got_rate;

  -- (4) Grace-day + fully-inside total_price short-circuit.
  SELECT o.capacity_site_nights, o.booked_site_nights, o.revenue_confirmed, o.occupancy_rate
  INTO got_cap, got_booked, got_rev, got_rate
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_grace;
  IF got_cap IS DISTINCT FROM 22 THEN
    RAISE EXCEPTION 'grace capacity want 22 got %', got_cap;
  END IF;
  IF got_booked IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'grace booked want 1 got %', got_booked;
  END IF;
  IF got_rev IS DISTINCT FROM v_grace_total THEN
    RAISE EXCEPTION 'grace revenue want % (stored total) got %', v_grace_total, got_rev;
  END IF;
  IF got_rate IS DISTINCT FROM 0.0455 THEN
    RAISE EXCEPTION 'grace rate want 0.0455 got %', got_rate;
  END IF;
  RAISE NOTICE 'ok grace-day booked=1 capacity=% revenue=% rate=%', got_cap, got_rev, got_rate;

  -- (5) Fallback.
  SELECT o.revenue_confirmed, o.booked_site_nights, o.occupancy_rate
  INTO got_rev, got_booked, got_rate
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_fall;
  IF got_booked IS DISTINCT FROM 30 THEN
    RAISE EXCEPTION 'fallback booked want 30 got %', got_booked;
  END IF;
  IF got_rev IS DISTINCT FROM v_fall_expect THEN
    RAISE EXCEPTION 'fallback revenue want % got %', v_fall_expect, got_rev;
  END IF;
  IF got_rate IS DISTINCT FROM 1.0000 THEN
    RAISE EXCEPTION 'fallback rate want 1.0000 got %', got_rate;
  END IF;
  RAISE NOTICE 'ok fallback revenue=% rate=%', got_rev, got_rate;

  -- (6) Pending / expired / cancelled / blocked.
  SELECT
    o.pending_site_nights, o.booked_site_nights, o.blocked_site_nights, o.revenue_confirmed
  INTO got_pending, got_booked, got_blocked, got_rev
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_holds;
  IF got_pending IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'holds pending want 2 (live only) got %', got_pending;
  END IF;
  IF got_booked IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'holds booked want 0 got %', got_booked;
  END IF;
  IF got_blocked IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'holds blocked want 2 got %', got_blocked;
  END IF;
  IF got_rev IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'holds revenue want 0 (pending/cancelled ignored) got %', got_rev;
  END IF;
  RAISE NOTICE 'ok holds pending=% blocked=% revenue=0', got_pending, got_blocked;

  SELECT count(*), count(DISTINCT o.site_id)
  INTO got_n, got_distinct
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o;
  IF got_n IS DISTINCT FROM 16 OR got_distinct IS DISTINCT FROM 16 THEN
    RAISE EXCEPTION 'want exactly 16 distinct site rows; got count=% distinct=%',
      got_n, got_distinct;
  END IF;

  -- (7) create_booking persists both snapshot columns (trusted writer path).
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  v_create_in := (timezone('utc', now()))::date + 21;
  v_create_out := v_create_in + 2;
  SELECT c.id
  INTO v_create_id
  FROM public.create_booking(
    v_site_create, v_create_in, v_create_out, v_guest, 2
  ) AS c;
  IF v_create_id IS NULL THEN
    RAISE EXCEPTION 'create_booking returned no row';
  END IF;
  SELECT b.price_base_snapshot, b.pricing_rules_snapshot
  INTO v_snap_base, v_snap_rules
  FROM public.bookings AS b
  WHERE b.id = v_create_id;
  IF v_snap_base IS DISTINCT FROM 75.00 THEN
    RAISE EXCEPTION 'create_booking price_base_snapshot want 75 got %', v_snap_base;
  END IF;
  IF v_snap_rules IS DISTINCT FROM '{"weekend":{"amount":150}}'::jsonb THEN
    RAISE EXCEPTION 'create_booking pricing_rules_snapshot want weekend 150 got %',
      v_snap_rules;
  END IF;
  SELECT b.pet_count, b.pet_fee_snapshot, b.total_price
  INTO v_pet_count, v_pet_snap, got_rev
  FROM public.bookings AS b
  WHERE b.id = v_create_id;
  IF v_pet_count IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'omitted p_pets must persist pet_count 0, got %', v_pet_count;
  END IF;
  IF got_rev IS DISTINCT FROM public.site_stay_total_price(
       75, '{"weekend":{"amount":150}}'::jsonb, v_create_in, v_create_out, 2
     ) THEN
    RAISE EXCEPTION 'omitted p_pets must keep the prior stay total, got %', got_rev;
  END IF;
  RAISE NOTICE 'ok create_booking snapshots base=% rules=% pets=0', v_snap_base, v_snap_rules;

  -- Owner JWT again for freeze / NULL-fallback occupancy asserts.
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);

  -- (8) Snapshot freeze: revenue stable after site flattened to $50.
  SELECT o.revenue_confirmed
  INTO got_rev
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_freeze;
  IF got_rev IS DISTINCT FROM v_edge_expect THEN
    RAISE EXCEPTION 'freeze pre-change revenue want % got %', v_edge_expect, got_rev;
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.sites
  SET price_per_night_base = 50, pricing_rules = v_flat_rules
  WHERE id = v_site_freeze;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  SELECT o.revenue_confirmed
  INTO got_rev
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_freeze;
  IF got_rev IS DISTINCT FROM v_edge_expect THEN
    RAISE EXCEPTION
      'freeze post-change revenue want % (snapshot) got % (drifted toward flat?)',
      v_edge_expect, got_rev;
  END IF;
  IF got_rev = v_edge_even THEN
    RAISE EXCEPTION 'freeze revenue matched flat reprice % — snapshot ignored',
      v_edge_even;
  END IF;
  RAISE NOTICE 'ok snapshot freeze revenue=% after site flatten', got_rev;

  -- (9) NULL-snapshot fallback: same stay reweights when site flattens.
  SELECT o.revenue_confirmed
  INTO got_rev
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_nullfb;
  IF got_rev IS DISTINCT FROM v_edge_expect THEN
    RAISE EXCEPTION 'nullfb pre-change revenue want % got %', v_edge_expect, got_rev;
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.sites
  SET price_per_night_base = 50, pricing_rules = v_flat_rules
  WHERE id = v_site_nullfb;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  SELECT o.revenue_confirmed
  INTO got_rev
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_nullfb;
  IF got_rev IS DISTINCT FROM v_edge_even THEN
    RAISE EXCEPTION
      'nullfb post-change revenue want % (flat fallback) got %',
      v_edge_even, got_rev;
  END IF;
  IF got_rev = v_edge_expect THEN
    RAISE EXCEPTION 'nullfb revenue stayed at weekend % — fallback not used',
      v_edge_expect;
  END IF;
  RAISE NOTICE 'ok NULL-snapshot fallback reweighted to %', got_rev;

  -- (10) Child-fee edge revenue uses the booking snapshot, not live bands.
  SELECT o.revenue_confirmed
  INTO got_rev
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_child;
  IF got_rev IS DISTINCT FROM v_child_edge_expect THEN
    RAISE EXCEPTION 'child-fee edge revenue want % got %',
      v_child_edge_expect, got_rev;
  END IF;

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  BEGIN
    PERFORM public.set_campground_age_bands(
      v_park,
      jsonb_build_array(
        jsonb_build_object(
          'code', 'child',
          'age_min', 0,
          'age_max', 9999999999,
          'nightly_amount', 10
        )
      )
    );
    RAISE EXCEPTION 'oversized age_max should raise invalid_bands';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS
        err_state = RETURNED_SQLSTATE,
        err_detail = PG_EXCEPTION_DETAIL;
      IF err_state IS DISTINCT FROM '22023'
         OR err_detail IS DISTINCT FROM 'invalid_bands' THEN
        RAISE EXCEPTION 'oversized age_max want 22023/invalid_bands got % / %',
          err_state, err_detail;
      END IF;
  END;
  BEGIN
    PERFORM public.set_campground_age_bands(
      v_park,
      jsonb_build_array(
        jsonb_build_object(
          'code', 'child',
          'age_min', 0,
          'age_max', 16,
          'nightly_amount', 10,
          'sort_order', 9999999999
        )
      )
    );
    RAISE EXCEPTION 'oversized sort_order should raise invalid_bands';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS
        err_state = RETURNED_SQLSTATE,
        err_detail = PG_EXCEPTION_DETAIL;
      IF err_state IS DISTINCT FROM '22023'
         OR err_detail IS DISTINCT FROM 'invalid_bands' THEN
        RAISE EXCEPTION 'oversized sort_order want 22023/invalid_bands got % / %',
          err_state, err_detail;
      END IF;
  END;
  PERFORM public.set_campground_age_bands(
    v_park,
    jsonb_build_array(
      jsonb_build_object(
        'code', 'child',
        'age_min', 0,
        'age_max', 16,
        'nightly_amount', 50,
        'counts_toward_capacity', true,
        'counts_toward_included', true,
        'sort_order', 1
      )
    )
  );

  SELECT o.revenue_confirmed
  INTO got_rev
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_child;
  IF got_rev IS DISTINCT FROM v_child_edge_expect THEN
    RAISE EXCEPTION
      'child-fee revenue drifted after band edit: want % got %',
      v_child_edge_expect, got_rev;
  END IF;
  IF got_rev = v_child_live_drift THEN
    RAISE EXCEPTION 'child-fee revenue matched live $50 bands — snapshot ignored';
  END IF;
  RAISE NOTICE 'ok child-fee snapshot revenue=% after band edit', got_rev;

  -- create_booking persists party snapshot columns.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  v_create_in := (timezone('utc', now()))::date + 28;
  v_create_out := v_create_in + 2;
  SELECT c.id
  INTO v_party_id
  FROM public.create_booking(
    v_site_child,
    v_create_in,
    v_create_out,
    v_guest,
    NULL,
    1,
    ARRAY[8]::smallint[]
  ) AS c;
  IF v_party_id IS NULL THEN
    RAISE EXCEPTION 'create_booking party path returned no row';
  END IF;
  SELECT b.adult_count, b.child_ages, b.age_bands_snapshot, b.total_price
  INTO v_adult_count, v_child_ages, v_bands_snap, got_rev
  FROM public.bookings AS b
  WHERE b.id = v_party_id;
  IF v_adult_count IS DISTINCT FROM 1
     OR v_child_ages IS DISTINCT FROM ARRAY[8]::smallint[] THEN
    RAISE EXCEPTION 'create_booking party snapshot want adult 1 ages {8}';
  END IF;
  IF v_bands_snap IS NULL OR jsonb_typeof(v_bands_snap) IS DISTINCT FROM 'array'
     OR jsonb_array_length(v_bands_snap) <> 1 THEN
    RAISE EXCEPTION 'create_booking age_bands_snapshot want 1 band got %', v_bands_snap;
  END IF;
  -- Live band is now $50; price follows Occ-Child weekend rules for these dates.
  IF got_rev IS DISTINCT FROM public.site_stay_total_price(
       100, v_child_rules, v_create_in, v_create_out,
       NULL, 1, ARRAY[8]::smallint[],
       public.campground_age_bands_snapshot(v_park)
     ) THEN
    RAISE EXCEPTION 'create_booking child-fee total want helper stay got %', got_rev;
  END IF;
  RAISE NOTICE 'ok create_booking party snapshot total=%', got_rev;

  -- (11) Pet-fee edge revenue uses the booking snapshot, not the live park fee.
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  SELECT o.revenue_confirmed
  INTO got_rev
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_pet;
  IF got_rev IS DISTINCT FROM v_pet_edge_expect THEN
    RAISE EXCEPTION 'pet-fee edge revenue want % got %', v_pet_edge_expect, got_rev;
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.campgrounds
  SET pet_fee_amount = 40.00
  WHERE id = v_park;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  SELECT o.revenue_confirmed
  INTO got_rev
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_pet;
  IF got_rev IS DISTINCT FROM v_pet_edge_expect THEN
    RAISE EXCEPTION
      'pet-fee revenue drifted after park fee edit: want % got %',
      v_pet_edge_expect, got_rev;
  END IF;
  RAISE NOTICE 'ok pet-fee snapshot revenue=% after fee edit', got_rev;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.campgrounds
  SET pet_fee_amount = 5.00, pet_fee_mode = 'per_night'
  WHERE id = v_park;
  -- Prior create_booking calls left open holds; the guest cap is 3.
  UPDATE public.bookings
  SET status_id = v_cancelled_id,
      hold_expires_at = NULL,
      updated_at = clock_timestamp()
  WHERE user_id = v_guest
    AND status_id = v_pending_id;
  v_create_in := (timezone('utc', now()))::date + 35;
  v_create_out := v_create_in + 2;
  SELECT c.id, c.total_price
  INTO v_pet_create_id, got_rev
  FROM public.create_booking(
    v_site_pet, v_create_in, v_create_out, v_guest, 2, NULL, NULL, 2
  ) AS c;
  IF v_pet_create_id IS NULL THEN
    RAISE EXCEPTION 'create_booking pet path returned no row';
  END IF;
  SELECT b.pet_count, b.pet_fee_snapshot
  INTO v_pet_count, v_pet_snap
  FROM public.bookings AS b
  WHERE b.id = v_pet_create_id;
  IF v_pet_count IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'create_booking pet_count want 2 got %', v_pet_count;
  END IF;
  IF v_pet_snap ->> 'pet_fee_mode' IS DISTINCT FROM 'per_night'
     OR (v_pet_snap ->> 'pet_fee_amount')::numeric IS DISTINCT FROM 5.00
     OR (v_pet_snap ->> 'pet_fee_total')::numeric IS DISTINCT FROM 20.00 THEN
    RAISE EXCEPTION 'create_booking pet_fee_snapshot want 5/night total 20 got %',
      v_pet_snap;
  END IF;
  IF got_rev IS DISTINCT FROM (
       public.site_stay_total_price(
         100, v_child_rules, v_create_in, v_create_out, 2
       ) + 20
     ) THEN
    RAISE EXCEPTION 'create_booking pet total want site stay + 20, got %', got_rev;
  END IF;

  UPDATE public.sites SET max_pets = 0 WHERE id = v_site_pet;
  BEGIN
    PERFORM public.create_booking(
      v_site_pet, v_create_in + 7, v_create_out + 7, v_guest, 2, NULL, NULL, 1
    );
    RAISE EXCEPTION 'max_pets=0 must reject p_pets > 0';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS
        err_state = RETURNED_SQLSTATE,
        err_detail = PG_EXCEPTION_DETAIL;
      IF err_detail IS DISTINCT FROM 'over_pet_capacity' THEN
        RAISE EXCEPTION 'max_pets=0 want over_pet_capacity got % / %',
          err_state, err_detail;
      END IF;
  END;
  RAISE NOTICE 'ok create_booking pet snapshot total=%', got_rev;

  -- (12) Mixed-age party edge revenue uses the booking snapshot.
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  IF public.site_stay_total_price(
       100, v_child_rules,
       DATE '2026-05-29', DATE '2026-06-02',
       4, 1, ARRAY[3, 8, 16]::smallint[],
       v_mixed_bands
     ) IS DISTINCT FROM v_mixed_edge_total THEN
    RAISE EXCEPTION 'mixed-age stay_total helper drift (want %)', v_mixed_edge_total;
  END IF;
  SELECT o.revenue_confirmed
  INTO got_rev
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_mixed;
  IF got_rev IS DISTINCT FROM v_mixed_edge_expect THEN
    RAISE EXCEPTION 'mixed-age edge revenue want % got %',
      v_mixed_edge_expect, got_rev;
  END IF;
  RAISE NOTICE 'ok mixed-age snapshot revenue=%', got_rev;

  -- (13) Zero-fee pets keep site-only revenue after a later park fee edit.
  SELECT o.revenue_confirmed
  INTO got_rev
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_zeropet;
  IF got_rev IS DISTINCT FROM v_zeropet_edge_expect THEN
    RAISE EXCEPTION 'zero-fee pet edge revenue want % got %',
      v_zeropet_edge_expect, got_rev;
  END IF;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.campgrounds SET pet_fee_amount = 40.00 WHERE id = v_park;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  SELECT o.revenue_confirmed
  INTO got_rev
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_zeropet;
  IF got_rev IS DISTINCT FROM v_zeropet_edge_expect THEN
    RAISE EXCEPTION
      'zero-fee pet revenue drifted after fee edit: want % got %',
      v_zeropet_edge_expect, got_rev;
  END IF;
  RAISE NOTICE 'ok zero-fee pet snapshot revenue=%', got_rev;

  -- (14) Combined child-age + pet fees stay frozen after a mid-stay reprice.
  -- Earlier sections left the live park fee at $40 and the live bands at
  -- child $50. Restore the booking-time values so the later edits change
  -- site price, age bands, and pet fee together.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.campgrounds
  SET pet_fee_amount = 5.00, pet_fee_mode = 'per_night'
  WHERE id = v_park;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  PERFORM public.set_campground_age_bands(v_park, v_mixed_bands);
  IF public.site_stay_total_price(
       100, v_child_rules,
       DATE '2026-05-29', DATE '2026-06-02',
       4, 1, ARRAY[3, 8, 16]::smallint[],
       v_mixed_bands,
       1, 5.00, 'per_night'
     ) IS DISTINCT FROM v_combo_edge_total THEN
    RAISE EXCEPTION 'combined stay_total helper drift (want %)', v_combo_edge_total;
  END IF;
  SELECT o.revenue_confirmed
  INTO got_rev
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_combo;
  IF got_rev IS DISTINCT FROM v_combo_edge_expect THEN
    RAISE EXCEPTION 'combined edge revenue want % got %',
      v_combo_edge_expect, got_rev;
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.sites
  SET price_per_night_base = 50, pricing_rules = v_flat_rules
  WHERE id = v_site_combo;
  UPDATE public.campgrounds
  SET pet_fee_amount = 40.00
  WHERE id = v_park;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  PERFORM public.set_campground_age_bands(
    v_park,
    jsonb_build_array(
      jsonb_build_object(
        'code', 'child',
        'age_min', 0,
        'age_max', 16,
        'nightly_amount', 50,
        'counts_toward_capacity', true,
        'counts_toward_included', true,
        'sort_order', 1
      )
    )
  );
  SELECT o.revenue_confirmed
  INTO got_rev
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_combo;
  IF got_rev IS DISTINCT FROM v_combo_edge_expect THEN
    RAISE EXCEPTION
      'combined revenue drifted after mid-stay reprice: want % got %',
      v_combo_edge_expect, got_rev;
  END IF;
  v_combo_live_stay := public.site_stay_total_price(
    50, v_flat_rules,
    DATE '2026-05-29', DATE '2026-06-02',
    4, 1, ARRAY[3, 8, 16]::smallint[],
    public.campground_age_bands_snapshot(v_park),
    1, 40.00, 'per_night'
  );
  v_combo_live_overlap := public.site_stay_total_price(
    50, v_flat_rules,
    DATE '2026-06-01', DATE '2026-06-02',
    4, 1, ARRAY[3, 8, 16]::smallint[],
    public.campground_age_bands_snapshot(v_park),
    1, 40.00, 'per_night'
  );
  IF v_combo_live_stay IS NULL OR v_combo_live_stay <= 0
     OR v_combo_live_overlap IS NULL THEN
    RAISE EXCEPTION 'combined live reprice helper returned % / %',
      v_combo_live_stay, v_combo_live_overlap;
  END IF;
  v_combo_live_drift := round(
    v_combo_edge_total * v_combo_live_overlap / v_combo_live_stay,
    2
  );
  IF v_combo_live_drift IS NOT DISTINCT FROM v_combo_edge_expect
     OR got_rev IS NOT DISTINCT FROM v_combo_live_drift THEN
    RAISE EXCEPTION
      'combined live-reprice weight % must differ from snapshot revenue %',
      v_combo_live_drift, v_combo_edge_expect;
  END IF;
  RAISE NOTICE 'ok combined snapshot revenue=% after mid-stay reprice', got_rev;

  -- (15) per_stay pet fee is pro-rated across the overlap, not charged per night.
  IF public.site_stay_total_price(
       100, v_child_rules,
       DATE '2026-05-29', DATE '2026-06-02',
       2, NULL, NULL, NULL,
       1, 20.00, 'per_stay'
     ) IS DISTINCT FROM v_staypet_edge_total THEN
    RAISE EXCEPTION 'per_stay stay_total helper drift (want %)', v_staypet_edge_total;
  END IF;
  SELECT o.revenue_confirmed
  INTO got_rev
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_staypet;
  IF got_rev IS DISTINCT FROM v_staypet_edge_expect THEN
    RAISE EXCEPTION 'per_stay edge revenue want % got %',
      v_staypet_edge_expect, got_rev;
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.campgrounds
  SET pet_fee_amount = 40.00, pet_fee_mode = 'per_stay'
  WHERE id = v_park;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  SELECT o.revenue_confirmed
  INTO got_rev
  FROM public.campground_occupancy_by_site(v_park, v_from, v_to) AS o
  WHERE o.site_id = v_site_staypet;
  IF got_rev IS DISTINCT FROM v_staypet_edge_expect THEN
    RAISE EXCEPTION
      'per_stay revenue drifted after fee edit: want % got %',
      v_staypet_edge_expect, got_rev;
  END IF;
  RAISE NOTICE 'ok per_stay snapshot revenue=% after fee edit', got_rev;

  RAISE NOTICE
    'occupancy RPC smoke passed (mid/after/edge/grace/fallback/holds/snapshots + park_ops auth)';
END;
$smoke$;

ROLLBACK;

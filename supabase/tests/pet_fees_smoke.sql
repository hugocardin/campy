-- Pet-fee SQL smoke (#167 slice 3).
--
-- Happy and bad paths for pet helpers, combined child-age + pet-fee stay
-- estimates, max_pets = 0 rejections, and create_booking pet snapshots
-- (per_night and per_stay). Booking calls run as the guest; search calls
-- run as anon. Search omitted/zero pets stay in search_rpc_sort_smoke.sql.
--
-- Seeds park_ops rows inside one transaction, then ROLLBACKs.
--
-- Run via: npm run test:sql-smoke  (= sequential *_smoke.sql on the local fixture)
-- Do not run against the shared/live Supabase project.

BEGIN;

DO $smoke$
DECLARE
  v_owner uuid := 'a1670004-0000-4000-8000-000000000001';
  v_guest uuid := 'a1670004-0000-4000-8000-000000000002';
  v_park uuid := 'a1670004-0000-4000-8000-000000000010';
  v_closed uuid := 'a1670004-0000-4000-8000-000000000011';
  v_site uuid := 'a1670004-0000-4000-8000-000000000021';
  v_site_zero uuid := 'a1670004-0000-4000-8000-000000000022';
  v_site_closed uuid := 'a1670004-0000-4000-8000-000000000023';
  v_site_free uuid := 'a1670004-0000-4000-8000-000000000024';

  v_owner_role_id integer;
  v_user_role_id integer;
  v_site_type_id integer;
  v_cancelled_id integer;
  v_pending_id integer;
  v_category_id integer;
  v_amenity_id uuid;

  guest_jwt text;
  anon_jwt text := json_build_object('role', 'anon')::text;

  v_in date;
  v_out date;
  v_booking uuid;
  v_total numeric;
  v_helper numeric;
  v_pet_count smallint;
  v_snap jsonb;
  v_n bigint;
  v_bands jsonb := jsonb_build_array(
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
      'nightly_amount', 8,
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
  err_state text;
  err_msg text;
  err_detail text;
  err_hint text;
BEGIN
  SELECT ur.id INTO v_owner_role_id FROM public.user_roles AS ur WHERE ur.code = 'owner';
  SELECT ur.id INTO v_user_role_id FROM public.user_roles AS ur WHERE ur.code = 'user';
  SELECT st.id INTO v_site_type_id FROM public.site_types AS st WHERE st.code = 'RV' LIMIT 1;
  SELECT bs.id INTO v_cancelled_id FROM public.booking_statuses AS bs WHERE bs.name = 'cancelled';
  SELECT bs.id INTO v_pending_id FROM public.booking_statuses AS bs WHERE bs.name = 'pending';

  IF v_owner_role_id IS NULL OR v_user_role_id IS NULL THEN
    RAISE EXCEPTION 'user_roles missing owner/user';
  END IF;
  IF v_site_type_id IS NULL THEN
    RAISE EXCEPTION 'site_types missing RV';
  END IF;
  IF v_cancelled_id IS NULL OR v_pending_id IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing cancelled/pending';
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO auth.users (id, email) VALUES
    (v_owner, 'pet-fees-smoke-owner@example.com'),
    (v_guest, 'pet-fees-smoke-guest@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_owner, v_owner_role_id, 'Pet Fees Smoke Owner', 'pet-fees-smoke-owner@example.com'),
    (v_guest, v_user_role_id, 'Pet Fees Smoke Guest', 'pet-fees-smoke-guest@example.com')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        deleted_at = NULL;

  INSERT INTO public.campgrounds (
    id, owner_id, name, city, province, country, location, active,
    currency, commission_type_id, commission_value,
    pet_fee_amount, pet_fee_mode
  ) VALUES
    (
      v_park, v_owner, 'Pet Fees Smoke Park', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.22, 49.77), 4326)::public.geography,
      true, 'CAD', 1, 0, 5.00, 'per_night'
    ),
    (
      v_closed, v_owner, 'Pet Fees Smoke Closed', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.23, 49.78), 4326)::public.geography,
      true, 'CAD', 1, 0, 5.00, 'per_night'
    )
  ON CONFLICT (id) DO UPDATE
    SET owner_id = EXCLUDED.owner_id,
        active = true,
        pet_fee_amount = EXCLUDED.pet_fee_amount,
        pet_fee_mode = EXCLUDED.pet_fee_mode;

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

  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, max_pets, driveway_type, max_rig_length
  ) VALUES
    (v_site, v_park, 'PF-1', v_site_type_id, 50, '{}'::jsonb, 6, 2, 'BACK_IN', 40),
    (v_site_zero, v_park, 'PF-0', v_site_type_id, 50, '{}'::jsonb, 6, 0, 'BACK_IN', 40),
    (v_site_free, v_park, 'PF-FREE', v_site_type_id, 50, '{}'::jsonb, 6, 2, 'BACK_IN', 40),
    (v_site_closed, v_closed, 'PF-X', v_site_type_id, 50, '{}'::jsonb, 6, 2, 'BACK_IN', 40)
  ON CONFLICT (id) DO UPDATE
    SET max_pets = EXCLUDED.max_pets,
        price_per_night_base = EXCLUDED.price_per_night_base,
        max_guests = EXCLUDED.max_guests;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('sub', v_owner::text, 'role', 'authenticated')::text,
    true
  );
  PERFORM public.set_campground_age_bands(v_park, v_bands);
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  -- -------------------------------------------------------------------------
  -- Helpers: pet count, stay fee, combined child + pet estimate.
  -- -------------------------------------------------------------------------
  IF public.normalize_pet_count(NULL) IS DISTINCT FROM 0
     OR public.normalize_pet_count(0) IS DISTINCT FROM 0
     OR public.normalize_pet_count(-2) IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'omitted, zero, or negative pets must normalize to 0';
  END IF;
  IF public.normalize_pet_count(21) IS DISTINCT FROM 21 THEN
    RAISE EXCEPTION 'pets above 20 must clamp to 21 so search filters still apply';
  END IF;

  IF public.stay_pet_fee_total(2, 5, 'per_night', 3) IS DISTINCT FROM 30 THEN
    RAISE EXCEPTION 'per_night pet fee want 30';
  END IF;
  IF public.stay_pet_fee_total(2, 10, 'per_stay', 3) IS DISTINCT FROM 20 THEN
    RAISE EXCEPTION 'per_stay pet fee want 20';
  END IF;
  IF public.stay_pet_fee_total(2, 0, 'per_night', 3) IS DISTINCT FROM 0
     OR public.stay_pet_fee_total(0, 5, 'per_night', 3) IS DISTINCT FROM 0
     OR public.stay_pet_fee_total(1, 5, 'per_night', 0) IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'zero pets, zero amount, or zero nights must yield a 0 pet fee';
  END IF;

  v_in := DATE '2030-06-04';
  v_out := DATE '2030-06-06';
  v_helper := public.site_stay_total_price(
    50, '{}'::jsonb, v_in, v_out,
    NULL, 1, ARRAY[3, 8, 16]::smallint[],
    public.campground_age_bands_snapshot(v_park),
    1, 5.00, 'per_night'
  );
  -- 2 nights * (50 base + 8 child + 4 teen + 5 pet) = 134. Infant fee is 0.
  IF v_helper IS DISTINCT FROM 134.00 THEN
    RAISE EXCEPTION 'combined mixed-age + pet stay want 134, got %', v_helper;
  END IF;
  IF public.site_stay_total_price(
       50, '{}'::jsonb, v_in, v_out,
       NULL, 1, ARRAY[3, 8, 16]::smallint[],
       public.campground_age_bands_snapshot(v_park),
       1, 0, 'per_night'
     ) IS DISTINCT FROM 124.00 THEN
    RAISE EXCEPTION 'zero-fee pets must leave the child-age stay total unchanged';
  END IF;
  IF public.site_stay_total_price(
       50, '{}'::jsonb, v_out, v_in, NULL, 1, ARRAY[8]::smallint[],
       public.campground_age_bands_snapshot(v_park),
       1, 5.00, 'per_night'
     ) IS NOT NULL THEN
    RAISE EXCEPTION 'inverted stay dates must not price a combined estimate';
  END IF;
  -- 2 nights * (50 base + 8 child + 4 teen) + one $15 per_stay pet fee = 139.
  -- The same pets billed per night would be 124 + 30 = 154.
  IF public.site_stay_total_price(
       50, '{}'::jsonb, v_in, v_out,
       NULL, 1, ARRAY[3, 8, 16]::smallint[],
       public.campground_age_bands_snapshot(v_park),
       1, 15.00, 'per_stay'
     ) IS DISTINCT FROM 139.00 THEN
    RAISE EXCEPTION 'combined mixed-age + per_stay pet fee want 139';
  END IF;
  RAISE NOTICE 'ok pet helpers and combined child-age estimate';

  -- -------------------------------------------------------------------------
  -- Constraints and max_pets = 0 / capacity rejections.
  -- -------------------------------------------------------------------------
  BEGIN
    UPDATE public.campgrounds SET pet_fee_amount = -1 WHERE id = v_park;
    RAISE EXCEPTION 'negative pet_fee_amount must be rejected';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '23514' THEN
        RAISE EXCEPTION 'negative pet fee want check_violation, got % / %', err_state, err_msg;
      END IF;
  END;

  BEGIN
    UPDATE public.sites SET max_pets = 11 WHERE id = v_site;
    RAISE EXCEPTION 'max_pets 11 must be rejected';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '23514' THEN
        RAISE EXCEPTION 'max_pets 11 want check_violation, got % / %', err_state, err_msg;
      END IF;
  END;

  BEGIN
    UPDATE public.campgrounds SET pet_fee_mode = 'weekly' WHERE id = v_park;
    RAISE EXCEPTION 'unknown pet_fee_mode must be rejected';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '23514' THEN
        RAISE EXCEPTION 'unknown pet_fee_mode want check_violation, got % / %',
          err_state, err_msg;
      END IF;
  END;
  RAISE NOTICE 'ok pet fee and max_pets constraints';

  guest_jwt := json_build_object('sub', v_guest::text, 'role', 'authenticated')::text;
  v_in := (timezone('utc', now()))::date + 21;
  v_out := v_in + 2;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT c.id, c.total_price
  INTO v_booking, v_total
  FROM public.create_booking(
    v_site, v_in, v_out, NULL, NULL, 1, ARRAY[3, 8, 16]::smallint[], 1
  ) AS c;
  IF v_booking IS NULL THEN
    RAISE EXCEPTION 'combined child-age + pet booking returned no row';
  END IF;
  SELECT b.pet_count, b.pet_fee_snapshot, b.total_price
  INTO v_pet_count, v_snap, v_total
  FROM public.bookings AS b
  WHERE b.id = v_booking;
  IF v_pet_count IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'combined booking pet_count want 1, got %', v_pet_count;
  END IF;
  IF v_snap ->> 'pet_fee_mode' IS DISTINCT FROM 'per_night'
     OR (v_snap ->> 'pet_fee_total')::numeric IS DISTINCT FROM 10.00 THEN
    RAISE EXCEPTION 'combined booking pet_fee_total want 10 per_night, got %', v_snap;
  END IF;
  IF v_total IS DISTINCT FROM 134.00 THEN
    RAISE EXCEPTION 'combined booking total want 134, got %', v_total;
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.bookings
  SET status_id = v_cancelled_id, hold_expires_at = NULL
  WHERE id = v_booking;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT c.id, c.total_price
  INTO v_booking, v_total
  FROM public.create_booking(
    v_site_zero, v_in, v_out, NULL, 2, NULL, NULL, 0
  ) AS c;
  IF v_total IS DISTINCT FROM 100.00 THEN
    RAISE EXCEPTION 'max_pets=0 must still accept a no-pet stay, got %', v_total;
  END IF;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.bookings
  SET status_id = v_cancelled_id, hold_expires_at = NULL
  WHERE id = v_booking;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  BEGIN
    PERFORM public.create_booking(
      v_site_zero, v_in, v_out, NULL, 2, NULL, NULL, 1
    );
    RAISE EXCEPTION 'max_pets=0 must reject p_pets > 0';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS
        err_detail = PG_EXCEPTION_DETAIL,
        err_hint = PG_EXCEPTION_HINT;
      IF err_detail IS DISTINCT FROM 'over_pet_capacity' OR err_hint IS DISTINCT FROM '0' THEN
        RAISE EXCEPTION 'max_pets=0 want over_pet_capacity HINT 0, got % / %',
          err_detail, err_hint;
      END IF;
  END;

  BEGIN
    PERFORM public.create_booking(
      v_site, v_in, v_out, NULL, 2, NULL, NULL, 3
    );
    RAISE EXCEPTION 'pets above max_pets must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF err_detail IS DISTINCT FROM 'over_pet_capacity' THEN
        RAISE EXCEPTION 'over max_pets want over_pet_capacity, got %', err_detail;
      END IF;
  END;

  BEGIN
    PERFORM public.create_booking(
      v_site, v_in, v_out, NULL, 2, NULL, NULL, -1
    );
    RAISE EXCEPTION 'negative pet count must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF err_detail IS DISTINCT FROM 'invalid_pets' THEN
        RAISE EXCEPTION 'negative pets want invalid_pets, got %', err_detail;
      END IF;
  END;

  BEGIN
    PERFORM public.create_booking(
      v_site, v_in, v_out, NULL, 2, NULL, NULL, 21
    );
    RAISE EXCEPTION 'pet count 21 must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF err_detail IS DISTINCT FROM 'invalid_pets' THEN
        RAISE EXCEPTION 'pets 21 want invalid_pets, got %', err_detail;
      END IF;
  END;

  BEGIN
    PERFORM public.create_booking(
      v_site_closed, v_in, v_out, NULL, 2, NULL, NULL, 1
    );
    RAISE EXCEPTION 'pets on a park that is not pet-friendly must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF err_detail IS DISTINCT FROM 'pets_not_allowed' THEN
        RAISE EXCEPTION 'closed park pets want pets_not_allowed, got %', err_detail;
      END IF;
  END;
  RAISE NOTICE 'ok create_booking pet rejections';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.campgrounds
  SET pet_fee_amount = 0
  WHERE id = v_park;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT c.id, c.total_price
  INTO v_booking, v_total
  FROM public.create_booking(
    v_site_free, v_in + 7, v_out + 7, NULL, 2, NULL, NULL, 2
  ) AS c;
  SELECT b.pet_count, b.pet_fee_snapshot
  INTO v_pet_count, v_snap
  FROM public.bookings AS b
  WHERE b.id = v_booking;
  IF v_pet_count IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'zero-fee pets must still persist pet_count, got %', v_pet_count;
  END IF;
  IF (v_snap ->> 'pet_fee_amount')::numeric IS DISTINCT FROM 0
     OR (v_snap ->> 'pet_fee_total')::numeric IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'zero-fee snapshot want amount 0 total 0, got %', v_snap;
  END IF;
  IF v_total IS DISTINCT FROM 100.00 THEN
    RAISE EXCEPTION 'zero-fee pets must keep the site stay total, got %', v_total;
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.bookings
  SET status_id = v_cancelled_id, hold_expires_at = NULL
  WHERE id = v_booking;
  UPDATE public.campgrounds
  SET pet_fee_amount = 10.00, pet_fee_mode = 'per_stay'
  WHERE id = v_park;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT c.id, c.total_price
  INTO v_booking, v_total
  FROM public.create_booking(
    v_site, v_in + 14, v_out + 14, NULL, 2, NULL, NULL, 2
  ) AS c;
  SELECT b.pet_count, b.pet_fee_snapshot, b.total_price
  INTO v_pet_count, v_snap, v_total
  FROM public.bookings AS b
  WHERE b.id = v_booking;
  IF v_pet_count IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'per_stay booking pet_count want 2, got %', v_pet_count;
  END IF;
  IF v_snap ->> 'pet_fee_mode' IS DISTINCT FROM 'per_stay'
     OR (v_snap ->> 'pet_fee_amount')::numeric IS DISTINCT FROM 10.00
     OR (v_snap ->> 'pet_fee_total')::numeric IS DISTINCT FROM 20.00 THEN
    RAISE EXCEPTION 'per_stay snapshot want mode per_stay amount 10 total 20, got %',
      v_snap;
  END IF;
  -- 2 nights * $50 + one $10 * 2 pets stay fee. per_night would add $40.
  IF v_total IS DISTINCT FROM 120.00 THEN
    RAISE EXCEPTION 'per_stay booking must charge the pet fee once, got %', v_total;
  END IF;
  RAISE NOTICE 'ok create_booking per_stay snapshot total=%', v_total;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);
  SELECT count(*) INTO v_n
  FROM public.search_campgrounds(result_limit := 20, p_pets := 1) AS s
  WHERE s.id = v_park;
  -- Park still has PF-1 and PF-FREE with max_pets 2; PF-0 is hidden.
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'pet search must still return the pet-friendly park, got %', v_n;
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.sites SET max_pets = 0 WHERE campground_id = v_park;
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);
  SELECT count(*) INTO v_n
  FROM public.search_campgrounds(result_limit := 20, p_pets := 1) AS s
  WHERE s.id = v_park;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'max_pets=0 on every site must hide the park when p_pets > 0';
  END IF;
  SELECT count(*) INTO v_n
  FROM public.search_campgrounds(result_limit := 20, p_pets := 0) AS s
  WHERE s.id = v_park;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'max_pets=0 must keep the park visible when p_pets is 0';
  END IF;

  RAISE NOTICE
    'pet fees smoke passed (helpers, combined estimates, max_pets=0, booking bad paths)';
END;
$smoke$;

ROLLBACK;

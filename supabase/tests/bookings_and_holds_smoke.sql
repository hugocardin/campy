-- Bookings and holds SQL smoke (#167 slice 2).
--
-- create_booking happy and bad paths: overlapping confirmed / live-hold dates
-- rejected, half-open adjacent stays allowed, expired holds do not block a new
-- booking, invalid or inactive site/campground rejected, listing-currency
-- changes rejected after amounts exist, unauthorized guest/other-park access
-- blocked by RLS, and park owner / support admin can list that park (#196).
-- Park-ops list and support-admin SELECT need
-- 20261223230000_park_ops_bookings_rls.sql.
-- create_booking has no currency argument; amounts follow the
-- park listing currency, and the listing-currency lock is the mismatch guard.
-- Seeds park rows inside one transaction, then ROLLBACKs.
--
-- Run via: npm run test:sql-smoke  (= sequential *_smoke.sql on the local fixture)
-- Do not run against the shared/live Supabase project.

BEGIN;

DO $smoke$
DECLARE
  v_owner uuid := 'a1670002-0000-4000-8000-000000000001';
  v_other_owner uuid := 'a1670002-0000-4000-8000-000000000002';
  v_guest uuid := 'a1670002-0000-4000-8000-000000000003';
  v_other_guest uuid := 'a1670002-0000-4000-8000-000000000004';
  v_admin uuid := 'a1670002-0000-4000-8000-000000000005';
  v_deleted uuid := 'a1670002-0000-4000-8000-000000000006';
  v_park uuid := 'a1670002-0000-4000-8000-000000000010';
  v_inactive uuid := 'a1670002-0000-4000-8000-000000000011';
  v_other_park uuid := 'a1670002-0000-4000-8000-000000000012';
  v_site uuid := 'a1670002-0000-4000-8000-000000000021';
  v_site_hold uuid := 'a1670002-0000-4000-8000-000000000022';
  v_site_expired uuid := 'a1670002-0000-4000-8000-000000000023';
  v_site_inactive uuid := 'a1670002-0000-4000-8000-000000000024';
  v_missing_site uuid := 'a1670002-0000-4000-8000-000000000099';
  v_expired_hold uuid := 'a1670002-0000-4000-8000-000000000031';

  v_owner_role_id integer;
  v_user_role_id integer;
  v_admin_role_id integer;
  v_site_type_id integer;
  v_pending_id integer;
  v_confirmed_id integer;
  v_cancelled_id integer;

  owner_jwt text;
  other_owner_jwt text;
  guest_jwt text;
  other_guest_jwt text;
  admin_jwt text;
  deleted_jwt text;
  anon_jwt text := json_build_object('role', 'anon')::text;

  v_in date;
  v_out date;
  v_hold_in date;
  v_hold_out date;
  v_exp_in date;
  v_exp_out date;
  v_booking uuid;
  v_hold_booking uuid;
  v_replacement_booking uuid;
  v_adjacent_booking uuid;
  v_status integer;
  v_hold_expires timestamptz;
  v_total numeric;
  v_n bigint;
  v_currency text;
  err_state text;
  err_msg text;
BEGIN
  SELECT ur.id INTO v_owner_role_id FROM public.user_roles AS ur WHERE ur.code = 'owner';
  SELECT ur.id INTO v_user_role_id FROM public.user_roles AS ur WHERE ur.code = 'user';
  SELECT ur.id INTO v_admin_role_id FROM public.user_roles AS ur WHERE ur.code = 'admin';
  SELECT st.id INTO v_site_type_id FROM public.site_types AS st WHERE st.code = 'RV' LIMIT 1;
  SELECT bs.id INTO v_pending_id FROM public.booking_statuses AS bs WHERE bs.name = 'pending';
  SELECT bs.id INTO v_confirmed_id FROM public.booking_statuses AS bs WHERE bs.name = 'confirmed';
  SELECT bs.id INTO v_cancelled_id FROM public.booking_statuses AS bs WHERE bs.name = 'cancelled';

  IF v_owner_role_id IS NULL OR v_user_role_id IS NULL OR v_admin_role_id IS NULL THEN
    RAISE EXCEPTION 'user_roles missing owner/user/admin';
  END IF;
  IF v_site_type_id IS NULL THEN
    RAISE EXCEPTION 'site_types missing RV';
  END IF;
  IF v_pending_id IS NULL OR v_confirmed_id IS NULL OR v_cancelled_id IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing pending/confirmed/cancelled';
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO auth.users (id, email) VALUES
    (v_owner, 'bookings-smoke-owner@example.com'),
    (v_other_owner, 'bookings-smoke-other-owner@example.com'),
    (v_guest, 'bookings-smoke-guest@example.com'),
    (v_other_guest, 'bookings-smoke-other-guest@example.com'),
    (v_admin, 'bookings-smoke-admin@example.com'),
    (v_deleted, 'bookings-smoke-deleted@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_owner, v_owner_role_id, 'Bookings Smoke Owner', 'bookings-smoke-owner@example.com'),
    (v_other_owner, v_owner_role_id, 'Bookings Smoke Other Owner', 'bookings-smoke-other-owner@example.com'),
    (v_guest, v_user_role_id, 'Bookings Smoke Guest', 'bookings-smoke-guest@example.com'),
    (v_other_guest, v_user_role_id, 'Bookings Smoke Other Guest', 'bookings-smoke-other-guest@example.com'),
    (v_admin, v_admin_role_id, 'Bookings Smoke Admin', 'bookings-smoke-admin@example.com'),
    (v_deleted, v_user_role_id, 'Bookings Smoke Deleted', 'bookings-smoke-deleted@example.com')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        deleted_at = NULL;

  INSERT INTO public.campgrounds (
    id, owner_id, name, city, province, country, location, active,
    currency, commission_type_id, commission_value
  ) VALUES
    (
      v_park, v_owner, 'Bookings Smoke Park', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.16, 49.71), 4326)::public.geography,
      true, 'CAD', 1, 0
    ),
    (
      v_inactive, v_owner, 'Bookings Smoke Inactive', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.17, 49.72), 4326)::public.geography,
      false, 'CAD', 1, 0
    ),
    (
      v_other_park, v_other_owner, 'Bookings Smoke Other Park', 'Banff', 'AB', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.11, 49.31), 4326)::public.geography,
      true, 'USD', 1, 0
    )
  ON CONFLICT (id) DO UPDATE
    SET owner_id = EXCLUDED.owner_id,
        active = EXCLUDED.active,
        currency = EXCLUDED.currency;

  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length
  ) VALUES
    (v_site, v_park, 'BK-1', v_site_type_id, 40, '{}'::jsonb, 4, 'BACK_IN', 40),
    (v_site_hold, v_park, 'BK-2', v_site_type_id, 50, '{}'::jsonb, 4, 'BACK_IN', 40),
    (v_site_expired, v_park, 'BK-3', v_site_type_id, 60, '{}'::jsonb, 4, 'BACK_IN', 40),
    (v_site_inactive, v_inactive, 'BK-X', v_site_type_id, 40, '{}'::jsonb, 4, 'BACK_IN', 40)
  ON CONFLICT (id) DO UPDATE
    SET campground_id = EXCLUDED.campground_id,
        price_per_night_base = EXCLUDED.price_per_night_base,
        pricing_rules = EXCLUDED.pricing_rules;

  owner_jwt := json_build_object('sub', v_owner::text, 'role', 'authenticated')::text;
  other_owner_jwt := json_build_object('sub', v_other_owner::text, 'role', 'authenticated')::text;
  guest_jwt := json_build_object('sub', v_guest::text, 'role', 'authenticated')::text;
  other_guest_jwt := json_build_object('sub', v_other_guest::text, 'role', 'authenticated')::text;
  admin_jwt := json_build_object('sub', v_admin::text, 'role', 'authenticated')::text;
  deleted_jwt := json_build_object('sub', v_deleted::text, 'role', 'authenticated')::text;

  v_in := (timezone('utc', now()))::date + 21;
  v_out := v_in + 2;
  v_hold_in := v_in + 7;
  v_hold_out := v_hold_in + 2;
  v_exp_in := v_in + 14;
  v_exp_out := v_exp_in + 2;

  -- -------------------------------------------------------------------------
  -- Happy path: guest JWT create_booking returns a pending hold priced in CAD.
  -- -------------------------------------------------------------------------
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);

  SELECT c.id, c.status_id, c.hold_expires_at, c.total_price
    INTO v_booking, v_status, v_hold_expires, v_total
  FROM public.create_booking(v_site, v_in, v_out, NULL, 2) AS c;

  IF v_booking IS NULL THEN
    RAISE EXCEPTION 'create_booking happy path returned no row';
  END IF;
  IF v_status IS DISTINCT FROM v_pending_id THEN
    RAISE EXCEPTION 'create_booking happy path want pending, got %', v_status;
  END IF;
  IF v_hold_expires IS NULL OR v_hold_expires <= clock_timestamp() THEN
    RAISE EXCEPTION 'create_booking happy path want a live hold_expires_at, got %', v_hold_expires;
  END IF;
  IF v_total IS DISTINCT FROM 80.00 THEN
    RAISE EXCEPTION 'create_booking happy path want total 80.00 CAD, got %', v_total;
  END IF;
  SELECT c.currency INTO v_currency FROM public.campgrounds AS c WHERE c.id = v_park;
  IF v_currency IS DISTINCT FROM 'CAD' THEN
    RAISE EXCEPTION 'happy path park currency want CAD, got %', v_currency;
  END IF;
  RAISE NOTICE 'ok create_booking happy path id=% total=%', v_booking, v_total;

  -- Confirm the happy-path stay so overlap can assert confirmed dates too.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.bookings
  SET status_id = v_confirmed_id,
      hold_expires_at = NULL,
      updated_at = clock_timestamp()
  WHERE id = v_booking;

  -- Live pending hold on a second site (blocks overlapping dates).
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT c.id INTO v_hold_booking
  FROM public.create_booking(v_site_hold, v_hold_in, v_hold_out, NULL, 2) AS c;
  IF v_hold_booking IS NULL THEN
    RAISE EXCEPTION 'live hold create_booking returned no row';
  END IF;

  -- -------------------------------------------------------------------------
  -- Overlapping confirmed dates rejected.
  -- -------------------------------------------------------------------------
  BEGIN
    PERFORM public.create_booking(v_site, v_in, v_out, NULL, 2);
    RAISE EXCEPTION 'overlapping confirmed dates must be rejected';
  EXCEPTION
    WHEN exclusion_violation THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '23P01' THEN
        RAISE EXCEPTION 'confirmed overlap want 23P01, got % / %', err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM public.create_booking(v_site, v_in + 1, v_out + 1, NULL, 2);
    RAISE EXCEPTION 'partial overlapping confirmed dates must be rejected';
  EXCEPTION
    WHEN exclusion_violation THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '23P01' THEN
        RAISE EXCEPTION 'confirmed partial overlap want 23P01, got % / %', err_state, err_msg;
      END IF;
  END;
  RAISE NOTICE 'ok overlapping confirmed dates rejected';

  -- Half-open [check_in, check_out): a stay starting on check_out is free.
  SELECT c.id, c.status_id
    INTO v_adjacent_booking, v_status
  FROM public.create_booking(v_site, v_out, v_out + 2, NULL, 2) AS c;
  IF v_adjacent_booking IS NULL OR v_status IS DISTINCT FROM v_pending_id THEN
    RAISE EXCEPTION 'adjacent stay starting on check_out must be allowed';
  END IF;
  RAISE NOTICE 'ok adjacent stay starting on check_out allowed';

  -- -------------------------------------------------------------------------
  -- Overlapping live-hold dates rejected.
  -- -------------------------------------------------------------------------
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', other_guest_jwt, true);
  BEGIN
    PERFORM public.create_booking(v_site_hold, v_hold_in, v_hold_out, NULL, 2);
    RAISE EXCEPTION 'overlapping live-hold dates must be rejected';
  EXCEPTION
    WHEN exclusion_violation THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '23P01' THEN
        RAISE EXCEPTION 'live-hold overlap want 23P01, got % / %', err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM public.create_booking(v_site_hold, v_hold_in + 1, v_hold_out + 1, NULL, 2);
    RAISE EXCEPTION 'partial overlapping live-hold dates must be rejected';
  EXCEPTION
    WHEN exclusion_violation THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '23P01' THEN
        RAISE EXCEPTION 'live-hold partial overlap want 23P01, got % / %', err_state, err_msg;
      END IF;
  END;
  RAISE NOTICE 'ok overlapping live-hold dates rejected';

  -- -------------------------------------------------------------------------
  -- Expired hold does not block a new booking; create_booking cancels it.
  -- -------------------------------------------------------------------------
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id, guest_count
  ) VALUES (
    v_expired_hold, v_other_guest, v_site_expired, v_exp_in, v_exp_out, 120.00, v_pending_id, 2
  );
  UPDATE public.bookings
  SET hold_expires_at = clock_timestamp() - interval '1 hour'
  WHERE id = v_expired_hold;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT c.id, c.status_id
    INTO v_replacement_booking, v_status
  FROM public.create_booking(v_site_expired, v_exp_in, v_exp_out, NULL, 2) AS c;
  IF v_replacement_booking IS NULL OR v_status IS DISTINCT FROM v_pending_id THEN
    RAISE EXCEPTION 'expired hold must not block a new booking';
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  SELECT b.status_id, b.hold_expires_at
    INTO v_status, v_hold_expires
  FROM public.bookings AS b
  WHERE b.id = v_expired_hold;
  IF v_status IS DISTINCT FROM v_cancelled_id THEN
    RAISE EXCEPTION 'expired overlapping hold want cancelled, got %', v_status;
  END IF;
  IF v_hold_expires IS NOT NULL THEN
    RAISE EXCEPTION 'expired overlapping hold want hold_expires_at NULL, got %', v_hold_expires;
  END IF;
  RAISE NOTICE 'ok expired hold does not block new booking';

  -- -------------------------------------------------------------------------
  -- Invalid / inactive site or campground rejected.
  -- -------------------------------------------------------------------------
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);

  BEGIN
    PERFORM public.create_booking(v_missing_site, v_in + 30, v_in + 32, NULL, 2);
    RAISE EXCEPTION 'missing site must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM 'P0002' THEN
        RAISE EXCEPTION 'missing site want P0002, got % / %', err_state, err_msg;
      END IF;
  END;

  BEGIN
    PERFORM public.create_booking(v_site_inactive, v_in + 30, v_in + 32, NULL, 2);
    RAISE EXCEPTION 'inactive campground site must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM 'P0002' THEN
        RAISE EXCEPTION 'inactive park want P0002, got % / %', err_state, err_msg;
      END IF;
  END;
  RAISE NOTICE 'ok invalid/inactive site or campground rejected';

  -- -------------------------------------------------------------------------
  -- Currency: create_booking takes no currency and stores amounts in the park
  -- listing currency. Changing that listing currency after a booking exists
  -- is rejected (no FX).
  -- -------------------------------------------------------------------------
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  BEGIN
    UPDATE public.campgrounds SET currency = 'USD' WHERE id = v_park;
    RAISE EXCEPTION 'listing currency change after a booking must be rejected';
  EXCEPTION
    WHEN check_violation THEN
      GET STACKED DIAGNOSTICS err_msg = MESSAGE_TEXT;
      IF err_msg NOT LIKE 'campground_currency_locked:%' THEN
        RAISE EXCEPTION 'currency mismatch want campground_currency_locked, got %', err_msg;
      END IF;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '23514' OR err_msg NOT LIKE 'campground_currency_locked:%' THEN
        RAISE EXCEPTION 'currency mismatch want 23514 locked, got % / %', err_state, err_msg;
      END IF;
  END;
  SELECT c.currency INTO v_currency FROM public.campgrounds AS c WHERE c.id = v_park;
  IF v_currency IS DISTINCT FROM 'CAD' THEN
    RAISE EXCEPTION 'rejected currency change must leave CAD, got %', v_currency;
  END IF;
  RAISE NOTICE 'ok currency mismatch rejected';

  -- Soft-deleted guest cannot create a hold.
  UPDATE public.profiles SET deleted_at = clock_timestamp() WHERE id = v_deleted;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', deleted_jwt, true);
  BEGIN
    PERFORM public.create_booking(v_site, v_in + 40, v_in + 42, NULL, 2);
    RAISE EXCEPTION 'soft-deleted guest create_booking must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM 'U0001' THEN
        RAISE EXCEPTION 'deleted guest want U0001, got % / %', err_state, err_msg;
      END IF;
  END;

  -- Guest cannot book as another user.
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  BEGIN
    PERFORM public.create_booking(v_site, v_in + 40, v_in + 42, v_other_guest, 2);
    RAISE EXCEPTION 'p_user_id mismatch must be rejected';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'p_user_id mismatch want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  -- Anon must not EXECUTE create_booking. Passing a live guest id catches a
  -- grant regression that a missing p_user_id call would hide as 22023.
  EXECUTE 'RESET ROLE';
  IF has_function_privilege(
       'anon',
       'public.create_booking(uuid,date,date,uuid,integer,integer,smallint[],integer,text)',
       'execute'
     ) THEN
    RAISE EXCEPTION 'anon must not have EXECUTE on create_booking';
  END IF;
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);
  BEGIN
    PERFORM public.create_booking(v_site, v_in + 40, v_in + 42, v_guest, 2);
    RAISE EXCEPTION 'anon create_booking must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'anon create_booking want 42501, got % / %', err_state, err_msg;
      END IF;
  END;
  RAISE NOTICE 'ok unauthorized create_booking callers denied';

  -- -------------------------------------------------------------------------
  -- RLS: guest sees own row; other guest / other-park manager cannot read it;
  -- park owner and support admin can SELECT; client writes are denied.
  -- -------------------------------------------------------------------------
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  SELECT count(*) INTO v_n
  FROM public.bookings AS b
  WHERE b.id = v_booking AND b.status_id = v_confirmed_id;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'confirmed booking missing before RLS checks';
  END IF;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT count(*) INTO v_n FROM public.bookings WHERE id = v_booking;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'guest must SELECT own booking, got %', v_n;
  END IF;

  BEGIN
    PERFORM * FROM public.list_campground_bookings_for_ops(v_park);
    RAISE EXCEPTION 'booking guest park-ops booking list must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'booking guest park-ops list want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  BEGIN
    INSERT INTO public.bookings (
      user_id, site_id, check_in, check_out, total_price, status_id
    ) VALUES (
      v_guest, v_site, v_in + 50, v_in + 52, 80.00, v_pending_id
    );
    RAISE EXCEPTION 'guest INSERT on bookings must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'guest INSERT want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  BEGIN
    UPDATE public.bookings SET total_price = 1 WHERE id = v_booking;
    RAISE EXCEPTION 'guest UPDATE on bookings must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'guest UPDATE want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', other_guest_jwt, true);
  SELECT count(*) INTO v_n FROM public.bookings WHERE id = v_booking;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'other guest must not SELECT another guest booking, got %', v_n;
  END IF;

  BEGIN
    PERFORM * FROM public.list_campground_bookings_for_ops(v_park);
    RAISE EXCEPTION 'guest park-ops booking list must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'guest park-ops list want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  SELECT count(*) INTO v_n FROM public.bookings WHERE id = v_booking;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'park owner must SELECT booking on owned site, got %', v_n;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.list_campground_bookings_for_ops(v_park) AS ops
  WHERE ops.id = v_booking
    AND ops.guest_email = 'bookings-smoke-guest@example.com'
    AND ops.guest_full_name = 'Bookings Smoke Guest';
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'park owner list must include guest name and email, got %', v_n;
  END IF;

  EXECUTE 'RESET ROLE';
  UPDATE public.profiles
  SET deleted_at = clock_timestamp()
  WHERE id = v_guest;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  SELECT count(*) INTO v_n
  FROM public.list_campground_bookings_for_ops(v_park) AS ops
  WHERE ops.id = v_booking
    AND ops.guest_full_name IS NULL
    AND ops.guest_email IS NULL
    AND ops.guest_deleted IS TRUE;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'soft-deleted guest must hide name and email on park-ops list, got %', v_n;
  END IF;
  EXECUTE 'RESET ROLE';
  UPDATE public.profiles SET deleted_at = NULL WHERE id = v_guest;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);

  BEGIN
    UPDATE public.bookings SET total_price = 1 WHERE id = v_booking;
    RAISE EXCEPTION 'park owner UPDATE on bookings must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'park owner UPDATE want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  BEGIN
    DELETE FROM public.bookings WHERE id = v_booking;
    RAISE EXCEPTION 'park owner DELETE on bookings must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'park owner DELETE want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', other_owner_jwt, true);
  SELECT count(*) INTO v_n FROM public.bookings WHERE id = v_booking;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'other-park manager must not SELECT booking, got %', v_n;
  END IF;

  BEGIN
    PERFORM * FROM public.list_campground_bookings_for_ops(v_park);
    RAISE EXCEPTION 'other-park manager park-ops booking list must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'other-park manager park-ops list want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', admin_jwt, true);
  SELECT count(*) INTO v_n FROM public.bookings WHERE id = v_booking;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'support admin must SELECT park booking, got %', v_n;
  END IF;

  BEGIN
    PERFORM * FROM public.list_campground_bookings_for_ops(v_park);
    SELECT count(*) INTO v_n
    FROM public.list_campground_bookings_for_ops(v_park) AS ops
    WHERE ops.id = v_booking;
    IF v_n IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'support admin park-ops list must include booking, got %', v_n;
    END IF;
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      RAISE EXCEPTION 'support admin park-ops list failed % / %', err_state, err_msg;
  END;

  BEGIN
    DELETE FROM public.bookings WHERE id = v_booking;
    RAISE EXCEPTION 'support admin DELETE on bookings must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'support admin DELETE want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);
  BEGIN
    SELECT count(*) INTO v_n FROM public.bookings WHERE id = v_booking;
    RAISE EXCEPTION 'anon SELECT on bookings must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'anon SELECT want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  BEGIN
    PERFORM * FROM public.list_campground_bookings_for_ops(v_park);
    RAISE EXCEPTION 'anon park-ops booking list must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'anon park-ops list want 42501, got % / %', err_state, err_msg;
      END IF;
  END;
  RAISE NOTICE 'ok unauthorized guest/manager RLS access blocked';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  SELECT count(*) INTO v_n FROM public.bookings WHERE id = v_booking;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'denied writes must leave the confirmed booking, got %', v_n;
  END IF;

  RAISE NOTICE
    'bookings and holds smoke passed (happy path, overlap, expiry, inactive, currency, RLS)';
END;
$smoke$;

ROLLBACK;

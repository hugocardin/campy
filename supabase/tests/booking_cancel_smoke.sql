-- Confirmed booking cancel SQL smoke (#233).
-- Guest cancel, park cancel with required reason, dates freed, audit row,
-- check-in passed / not confirmed refused, and permission denials.
-- Needs 20261224150000_cancel_confirmed_bookings.sql.
-- Seeds rows inside one transaction, then ROLLBACKs.
--
-- Run via: npm run test:sql-smoke
-- Do not run against the shared/live Supabase project.

BEGIN;

DO $smoke$
DECLARE
  v_owner uuid := 'a2330001-0000-4000-8000-000000000001';
  v_other_owner uuid := 'a2330001-0000-4000-8000-000000000002';
  v_guest uuid := 'a2330001-0000-4000-8000-000000000003';
  v_other_guest uuid := 'a2330001-0000-4000-8000-000000000004';
  v_admin uuid := 'a2330001-0000-4000-8000-000000000005';
  v_platform uuid := 'a2330001-0000-4000-8000-000000000006';
  v_park uuid := 'a2330001-0000-4000-8000-000000000010';
  v_other_park uuid := 'a2330001-0000-4000-8000-000000000011';
  v_site uuid := 'a2330001-0000-4000-8000-000000000021';
  v_site_admin uuid := 'a2330001-0000-4000-8000-000000000022';
  v_site_platform uuid := 'a2330001-0000-4000-8000-000000000023';
  v_site_pending uuid := 'a2330001-0000-4000-8000-000000000024';
  v_site_past uuid := 'a2330001-0000-4000-8000-000000000025';
  v_site_season uuid := 'a2330001-0000-4000-8000-000000000026';
  v_other_site uuid := 'a2330001-0000-4000-8000-000000000027';
  v_season uuid := 'a2330001-0000-4000-8000-000000000030';

  v_owner_role_id integer;
  v_user_role_id integer;
  v_admin_role_id integer;
  v_platform_role_id integer;
  v_rv_type integer;
  v_pending_id integer;
  v_confirmed_id integer;
  v_cancelled_id integer;
  v_renewal_id integer;

  owner_jwt text;
  other_owner_jwt text;
  guest_jwt text;
  other_guest_jwt text;
  admin_jwt text;
  platform_jwt text;
  anon_jwt text := json_build_object('role', 'anon')::text;

  v_in date;
  v_out date;
  v_booking uuid;
  v_admin_booking uuid;
  v_platform_booking uuid;
  v_pending_booking uuid;
  v_past_booking uuid;
  v_season_booking uuid;
  v_other_booking uuid;
  v_rebook uuid;
  v_status integer;
  v_role text;
  v_reason text;
  v_actor uuid;
  v_n bigint;
  err_detail text;
BEGIN
  SELECT ur.id INTO v_owner_role_id FROM public.user_roles AS ur WHERE ur.code = 'owner';
  SELECT ur.id INTO v_user_role_id FROM public.user_roles AS ur WHERE ur.code = 'user';
  SELECT ur.id INTO v_admin_role_id FROM public.user_roles AS ur WHERE ur.code = 'admin';
  SELECT ur.id INTO v_platform_role_id FROM public.user_roles AS ur WHERE ur.code = 'platform_admin';
  SELECT st.id INTO v_rv_type FROM public.site_types AS st WHERE st.code = 'RV' LIMIT 1;
  SELECT bs.id INTO v_pending_id FROM public.booking_statuses AS bs WHERE bs.name = 'pending';
  SELECT bs.id INTO v_confirmed_id FROM public.booking_statuses AS bs WHERE bs.name = 'confirmed';
  SELECT bs.id INTO v_cancelled_id FROM public.booking_statuses AS bs WHERE bs.name = 'cancelled';
  SELECT bs.id INTO v_renewal_id FROM public.booking_statuses AS bs WHERE bs.name = 'renewal_hold';

  IF v_owner_role_id IS NULL OR v_admin_role_id IS NULL OR v_platform_role_id IS NULL
     OR v_rv_type IS NULL OR v_confirmed_id IS NULL OR v_cancelled_id IS NULL THEN
    RAISE EXCEPTION 'lookups missing for booking cancel smoke';
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO auth.users (id, email) VALUES
    (v_owner, 'cancel-smoke-owner@example.com'),
    (v_other_owner, 'cancel-smoke-other-owner@example.com'),
    (v_guest, 'cancel-smoke-guest@example.com'),
    (v_other_guest, 'cancel-smoke-other-guest@example.com'),
    (v_admin, 'cancel-smoke-admin@example.com'),
    (v_platform, 'cancel-smoke-platform@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_owner, v_owner_role_id, 'Cancel Smoke Owner', 'cancel-smoke-owner@example.com'),
    (v_other_owner, v_owner_role_id, 'Cancel Smoke Other Owner', 'cancel-smoke-other-owner@example.com'),
    (v_guest, v_user_role_id, 'Cancel Smoke Guest', 'cancel-smoke-guest@example.com'),
    (v_other_guest, v_user_role_id, 'Cancel Smoke Other Guest', 'cancel-smoke-other-guest@example.com'),
    (v_admin, v_admin_role_id, 'Cancel Smoke Admin', 'cancel-smoke-admin@example.com'),
    (v_platform, v_platform_role_id, 'Cancel Smoke Platform', 'cancel-smoke-platform@example.com')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        deleted_at = NULL;

  INSERT INTO public.campgrounds (
    id, owner_id, name, city, province, country, location, active,
    currency, commission_type_id, commission_value, timezone
  ) VALUES
    (
      v_park, v_owner, 'Cancel Smoke Park', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.18, 49.73), 4326)::public.geography,
      true, 'CAD', 1, 0, 'America/Vancouver'
    ),
    (
      v_other_park, v_other_owner, 'Cancel Smoke Other Park', 'Banff', 'AB', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-115.57, 51.18), 4326)::public.geography,
      true, 'CAD', 1, 0, 'America/Edmonton'
    )
  ON CONFLICT (id) DO UPDATE
    SET owner_id = EXCLUDED.owner_id,
        active = true,
        timezone = EXCLUDED.timezone;

  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, min_stay_nights, stay_mode
  ) VALUES
    (v_site, v_park, 'CX-GUEST', v_rv_type, 40, '{}'::jsonb, 6, 'BACK_IN', 40, 1, 'nightly'),
    (v_site_admin, v_park, 'CX-ADMIN', v_rv_type, 40, '{}'::jsonb, 6, 'BACK_IN', 40, 1, 'nightly'),
    (v_site_platform, v_park, 'CX-PLAT', v_rv_type, 40, '{}'::jsonb, 6, 'BACK_IN', 40, 1, 'nightly'),
    (v_site_pending, v_park, 'CX-PEND', v_rv_type, 40, '{}'::jsonb, 6, 'BACK_IN', 40, 1, 'nightly'),
    (v_site_past, v_park, 'CX-PAST', v_rv_type, 40, '{}'::jsonb, 6, 'BACK_IN', 40, 1, 'nightly'),
    (v_site_season, v_park, 'CX-SEAS', v_rv_type, 40, '{}'::jsonb, 6, 'BACK_IN', 40, 1, 'seasonal'),
    (v_other_site, v_other_park, 'CX-OTHER', v_rv_type, 40, '{}'::jsonb, 6, 'BACK_IN', 40, 1, 'nightly')
  ON CONFLICT (id) DO UPDATE
    SET campground_id = EXCLUDED.campground_id,
        stay_mode = EXCLUDED.stay_mode;

  owner_jwt := json_build_object('sub', v_owner::text, 'role', 'authenticated')::text;
  other_owner_jwt := json_build_object('sub', v_other_owner::text, 'role', 'authenticated')::text;
  guest_jwt := json_build_object('sub', v_guest::text, 'role', 'authenticated')::text;
  other_guest_jwt := json_build_object('sub', v_other_guest::text, 'role', 'authenticated')::text;
  admin_jwt := json_build_object('sub', v_admin::text, 'role', 'authenticated')::text;
  platform_jwt := json_build_object('sub', v_platform::text, 'role', 'authenticated')::text;

  v_in := (timezone('America/Vancouver', now()))::date + 21;
  v_out := v_in + 2;

  -- Guest confirmed booking.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT c.id INTO v_booking
  FROM public.create_booking(v_site, v_in, v_out, NULL, 2) AS c;
  EXECUTE 'RESET ROLE';
  UPDATE public.bookings
  SET status_id = v_confirmed_id, hold_expires_at = NULL, updated_at = clock_timestamp()
  WHERE id = v_booking;

  -- Other guest cannot cancel it.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', other_guest_jwt, true);
  BEGIN
    PERFORM * FROM public.cancel_my_confirmed_booking(v_booking);
    RAISE EXCEPTION 'other guest must not cancel';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF SQLERRM LIKE 'other guest must not cancel%' THEN
        RAISE;
      END IF;
      IF SQLSTATE IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'other guest want 42501, got % %', SQLSTATE, SQLERRM;
      END IF;
  END;

  -- Guest cannot use park-side cancel.
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  BEGIN
    PERFORM * FROM public.park_cancel_confirmed_booking(v_booking, 'guest trying park cancel');
    RAISE EXCEPTION 'guest must not park-cancel';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      IF SQLERRM LIKE 'guest must not park-cancel%' THEN
        RAISE;
      END IF;
      IF SQLSTATE IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'guest park-cancel want 42501, got % %', SQLSTATE, SQLERRM;
      END IF;
  END;

  -- Other park owner cannot cancel.
  PERFORM set_config('request.jwt.claims', other_owner_jwt, true);
  BEGIN
    PERFORM * FROM public.park_cancel_confirmed_booking(v_booking, 'not my park');
    RAISE EXCEPTION 'other owner must not park-cancel';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      IF SQLERRM LIKE 'other owner must not park-cancel%' THEN
        RAISE;
      END IF;
      IF SQLSTATE IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'other owner want 42501, got % %', SQLSTATE, SQLERRM;
      END IF;
  END;

  -- Anonymous cannot cancel.
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);
  BEGIN
    PERFORM * FROM public.cancel_my_confirmed_booking(v_booking);
    RAISE EXCEPTION 'anon must not cancel';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      IF SQLERRM LIKE 'anon must not cancel%' THEN
        RAISE;
      END IF;
  END;
  BEGIN
    PERFORM * FROM public.park_cancel_confirmed_booking(v_booking, 'anon');
    RAISE EXCEPTION 'anon must not park-cancel';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      IF SQLERRM LIKE 'anon must not park-cancel%' THEN
        RAISE;
      END IF;
  END;

  -- Guest cancel succeeds without a reason.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  PERFORM * FROM public.cancel_my_confirmed_booking(v_booking);
  EXECUTE 'RESET ROLE';
  SELECT status_id INTO v_status FROM public.bookings WHERE id = v_booking;
  IF v_status IS DISTINCT FROM v_cancelled_id THEN
    RAISE EXCEPTION 'guest cancel want cancelled, got %', v_status;
  END IF;
  SELECT actor_id, actor_role, reason INTO v_actor, v_role, v_reason
  FROM public.booking_cancellations WHERE booking_id = v_booking;
  IF v_actor IS DISTINCT FROM v_guest OR v_role IS DISTINCT FROM 'guest' OR v_reason IS NOT NULL THEN
    RAISE EXCEPTION 'guest audit mismatch actor=% role=% reason=%', v_actor, v_role, v_reason;
  END IF;

  -- Dates are bookable again.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', other_guest_jwt, true);
  SELECT c.id INTO v_rebook
  FROM public.create_booking(v_site, v_in, v_out, NULL, 2) AS c;
  IF v_rebook IS NULL THEN
    RAISE EXCEPTION 'cancelled dates must be bookable again';
  END IF;

  -- Pending hold cannot use this flow.
  SELECT c.id INTO v_pending_booking
  FROM public.create_booking(v_site_pending, v_in, v_out, NULL, 2) AS c;
  BEGIN
    PERFORM * FROM public.cancel_my_confirmed_booking(v_pending_booking);
    RAISE EXCEPTION 'pending hold must not cancel here';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF SQLERRM LIKE 'pending hold must not cancel here%' THEN
        RAISE;
      END IF;
      IF err_detail IS DISTINCT FROM 'not_cancellable' THEN
        RAISE EXCEPTION 'pending want not_cancellable, got % %', err_detail, SQLERRM;
      END IF;
  END;

  -- Check-in already passed.
  EXECUTE 'RESET ROLE';
  INSERT INTO public.bookings (
    site_id, user_id, check_in, check_out, status_id, guest_count, total_price
  ) VALUES (
    v_site_past, v_guest,
    (timezone('America/Vancouver', now()))::date - 2,
    (timezone('America/Vancouver', now()))::date + 1,
    v_confirmed_id, 2, 80
  )
  RETURNING id INTO v_past_booking;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  BEGIN
    PERFORM * FROM public.cancel_my_confirmed_booking(v_past_booking);
    RAISE EXCEPTION 'passed check-in must not cancel';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF SQLERRM LIKE 'passed check-in must not cancel%' THEN
        RAISE;
      END IF;
      IF err_detail IS DISTINCT FROM 'check_in_passed' THEN
        RAISE EXCEPTION 'passed check-in want check_in_passed, got % %', err_detail, SQLERRM;
      END IF;
  END;

  -- Owner cancel requires a reason and records owner + reason.
  EXECUTE 'RESET ROLE';
  INSERT INTO public.bookings (
    site_id, user_id, check_in, check_out, status_id, guest_count, total_price
  ) VALUES (
    v_site_admin, v_guest, v_in, v_out, v_confirmed_id, 2, 80
  )
  RETURNING id INTO v_admin_booking;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  BEGIN
    PERFORM * FROM public.park_cancel_confirmed_booking(v_admin_booking, '   ');
    RAISE EXCEPTION 'blank park reason must fail';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF SQLERRM LIKE 'blank park reason must fail%' THEN
        RAISE;
      END IF;
      IF err_detail IS DISTINCT FROM 'reason_required' THEN
        RAISE EXCEPTION 'blank reason want reason_required, got % %', err_detail, SQLERRM;
      END IF;
  END;
  PERFORM * FROM public.park_cancel_confirmed_booking(
    v_admin_booking,
    'Site closed for repairs'
  );
  EXECUTE 'RESET ROLE';
  SELECT actor_role, reason INTO v_role, v_reason
  FROM public.booking_cancellations WHERE booking_id = v_admin_booking;
  IF v_role IS DISTINCT FROM 'owner' OR v_reason IS DISTINCT FROM 'Site closed for repairs' THEN
    RAISE EXCEPTION 'owner audit mismatch role=% reason=%', v_role, v_reason;
  END IF;
  SELECT status_id INTO v_status FROM public.bookings WHERE id = v_admin_booking;
  IF v_status IS DISTINCT FROM v_cancelled_id THEN
    RAISE EXCEPTION 'owner cancel want cancelled';
  END IF;

  -- Support admin can cancel any park.
  INSERT INTO public.bookings (
    site_id, user_id, check_in, check_out, status_id, guest_count, total_price
  ) VALUES (
    v_site_platform, v_guest, v_in + 7, v_out + 7, v_confirmed_id, 2, 80
  )
  RETURNING id INTO v_platform_booking;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', admin_jwt, true);
  PERFORM * FROM public.park_cancel_confirmed_booking(
    v_platform_booking,
    'Admin cancelled'
  );
  EXECUTE 'RESET ROLE';
  SELECT actor_role INTO v_role
  FROM public.booking_cancellations WHERE booking_id = v_platform_booking;
  IF v_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'admin audit want admin, got %', v_role;
  END IF;

  -- Platform admin cancel records platform_admin.
  EXECUTE 'RESET ROLE';
  INSERT INTO public.bookings (
    site_id, user_id, check_in, check_out, status_id, guest_count, total_price
  ) VALUES (
    v_other_site, v_guest, v_in, v_out, v_confirmed_id, 2, 80
  )
  RETURNING id INTO v_other_booking;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', platform_jwt, true);
  PERFORM * FROM public.park_cancel_confirmed_booking(
    v_other_booking,
    'Platform cancelled'
  );
  EXECUTE 'RESET ROLE';
  SELECT actor_role, reason INTO v_role, v_reason
  FROM public.booking_cancellations WHERE booking_id = v_other_booking;
  IF v_role IS DISTINCT FROM 'platform_admin' OR v_reason IS DISTINCT FROM 'Platform cancelled' THEN
    RAISE EXCEPTION 'platform audit mismatch role=% reason=%', v_role, v_reason;
  END IF;

  -- Seasonal confirmed stay can be cancelled before start.
  INSERT INTO public.campground_seasons (
    id, campground_id, name, start_date, end_date, active
  ) VALUES (
    v_season, v_park, 'Cancel Season', v_in + 40, v_in + 80, true
  );
  INSERT INTO public.bookings (
    site_id, user_id, check_in, check_out, status_id, guest_count, total_price,
    stay_type, season_id
  ) VALUES (
    v_site_season, v_guest, v_in + 40, v_in + 81, v_confirmed_id, 2, 1200,
    'seasonal', v_season
  )
  RETURNING id INTO v_season_booking;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  PERFORM * FROM public.cancel_my_confirmed_booking(v_season_booking);
  EXECUTE 'RESET ROLE';
  SELECT status_id INTO v_status FROM public.bookings WHERE id = v_season_booking;
  IF v_status IS DISTINCT FROM v_cancelled_id THEN
    RAISE EXCEPTION 'seasonal cancel want cancelled';
  END IF;

  -- Guest can read their cancel audit; other guest cannot.
  -- actor_id stays off the authenticated column grant.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT count(*) INTO v_n
  FROM public.booking_cancellations WHERE booking_id = v_booking;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'guest must see own cancel audit, got %', v_n;
  END IF;
  BEGIN
    SELECT actor_id INTO v_actor
    FROM public.booking_cancellations WHERE booking_id = v_booking;
    RAISE EXCEPTION 'guest must not read cancel actor_id';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      IF SQLERRM LIKE 'guest must not read cancel actor_id%' THEN
        RAISE;
      END IF;
      IF SQLSTATE IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'guest actor_id want 42501, got % %', SQLSTATE, SQLERRM;
      END IF;
  END;
  PERFORM set_config('request.jwt.claims', other_guest_jwt, true);
  SELECT count(*) INTO v_n
  FROM public.booking_cancellations WHERE booking_id = v_booking;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'other guest must not see cancel audit';
  END IF;

  RAISE NOTICE 'ok booking cancel smoke';
END
$smoke$;

ROLLBACK;

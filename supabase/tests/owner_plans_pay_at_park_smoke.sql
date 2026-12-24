-- Owner plans and pay-at-park SQL smoke (#231).
-- Commission rate vs minimum, plan-based deposit amounts, and
-- no-show / paid-at-park permissions.
-- Needs 20261224200000 and 20261224201000.
-- Seeds rows inside one transaction, then ROLLBACKs.
--
-- Run via: npm run test:sql-smoke
-- Do not run against the shared/live Supabase project.

BEGIN;

DO $smoke$
DECLARE
  v_owner uuid := 'a2310001-0000-4000-8000-000000000001';
  v_other_owner uuid := 'a2310001-0000-4000-8000-000000000002';
  v_guest uuid := 'a2310001-0000-4000-8000-000000000003';
  v_other_guest uuid := 'a2310001-0000-4000-8000-000000000004';
  v_admin uuid := 'a2310001-0000-4000-8000-000000000005';
  v_platform uuid := 'a2310001-0000-4000-8000-000000000006';
  v_park uuid := 'a2310001-0000-4000-8000-000000000010';
  v_pro_park uuid := 'a2310001-0000-4000-8000-000000000011';
  v_other_park uuid := 'a2310001-0000-4000-8000-000000000012';
  v_site uuid := 'a2310001-0000-4000-8000-000000000021';
  v_site_min uuid := 'a2310001-0000-4000-8000-000000000022';
  v_site_pro uuid := 'a2310001-0000-4000-8000-000000000023';
  v_site_admin uuid := 'a2310001-0000-4000-8000-000000000024';
  v_site_platform uuid := 'a2310001-0000-4000-8000-000000000025';
  v_site_rebook uuid := 'a2310001-0000-4000-8000-000000000026';
  v_other_site uuid := 'a2310001-0000-4000-8000-000000000027';

  v_owner_role_id integer;
  v_user_role_id integer;
  v_admin_role_id integer;
  v_platform_role_id integer;
  v_rv_type integer;
  v_confirmed_id integer;
  v_no_show_id integer;

  owner_jwt text;
  other_owner_jwt text;
  guest_jwt text;
  other_guest_jwt text;
  admin_jwt text;
  platform_jwt text;

  v_in date;
  v_out date;
  v_booking uuid;
  v_min_booking uuid;
  v_pro_booking uuid;
  v_admin_booking uuid;
  v_platform_booking uuid;
  v_other_booking uuid;
  v_rebook uuid;
  v_today date;
  v_total numeric;
  v_commission numeric;
  v_deposit numeric;
  v_due numeric;
  v_status text;
  v_plan text;
  v_terms_mode text;
  v_terms_percent numeric;
  v_terms_min numeric;
  v_n bigint;
  err_detail text;
BEGIN
  SELECT ur.id INTO v_owner_role_id FROM public.user_roles AS ur WHERE ur.code = 'owner';
  SELECT ur.id INTO v_user_role_id FROM public.user_roles AS ur WHERE ur.code = 'user';
  SELECT ur.id INTO v_admin_role_id FROM public.user_roles AS ur WHERE ur.code = 'admin';
  SELECT ur.id INTO v_platform_role_id FROM public.user_roles AS ur WHERE ur.code = 'platform_admin';
  SELECT st.id INTO v_rv_type FROM public.site_types AS st WHERE st.code = 'RV' LIMIT 1;
  SELECT bs.id INTO v_confirmed_id FROM public.booking_statuses AS bs WHERE bs.name = 'confirmed';
  SELECT bs.id INTO v_no_show_id FROM public.booking_statuses AS bs WHERE bs.name = 'no_show';

  IF v_owner_role_id IS NULL OR v_admin_role_id IS NULL OR v_platform_role_id IS NULL
     OR v_rv_type IS NULL OR v_confirmed_id IS NULL OR v_no_show_id IS NULL THEN
    RAISE EXCEPTION 'lookups missing for owner plans smoke';
  END IF;

  IF public.campy_plan_commission('starter', 'CAD', 100) IS DISTINCT FROM 12 THEN
    RAISE EXCEPTION 'starter 12%% of 100 want 12, got %',
      public.campy_plan_commission('starter', 'CAD', 100);
  END IF;
  IF public.campy_plan_commission('starter', 'CAD', 20) IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION 'starter minimum fee want 4, got %',
      public.campy_plan_commission('starter', 'CAD', 20);
  END IF;
  IF public.campy_plan_commission('pro', 'CAD', 100) IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'pro commission want 0, got %',
      public.campy_plan_commission('pro', 'CAD', 100);
  END IF;
  IF public.campy_plan_commission('starter', 'CAD', 3) IS DISTINCT FROM 3 THEN
    RAISE EXCEPTION 'commission cap want 3, got %',
      public.campy_plan_commission('starter', 'CAD', 3);
  END IF;

  SELECT count(*) INTO v_n
  FROM public.owner_plan_fees
  WHERE is_placeholder IS TRUE;
  IF v_n <> 9 THEN
    RAISE EXCEPTION 'placeholder plan fees want 9, got %', v_n;
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO auth.users (id, email) VALUES
    (v_owner, 'plans-smoke-owner@example.com'),
    (v_other_owner, 'plans-smoke-other-owner@example.com'),
    (v_guest, 'plans-smoke-guest@example.com'),
    (v_other_guest, 'plans-smoke-other-guest@example.com'),
    (v_admin, 'plans-smoke-admin@example.com'),
    (v_platform, 'plans-smoke-platform@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_owner, v_owner_role_id, 'Plans Smoke Owner', 'plans-smoke-owner@example.com'),
    (v_other_owner, v_owner_role_id, 'Plans Smoke Other Owner', 'plans-smoke-other-owner@example.com'),
    (v_guest, v_user_role_id, 'Plans Smoke Guest', 'plans-smoke-guest@example.com'),
    (v_other_guest, v_user_role_id, 'Plans Smoke Other Guest', 'plans-smoke-other-guest@example.com'),
    (v_admin, v_admin_role_id, 'Plans Smoke Admin', 'plans-smoke-admin@example.com'),
    (v_platform, v_platform_role_id, 'Plans Smoke Platform', 'plans-smoke-platform@example.com')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        deleted_at = NULL;

  INSERT INTO public.campgrounds (
    id, owner_id, name, city, province, country, location, active,
    currency, commission_type_id, commission_value, timezone,
    plan_code, payment_mode
  ) VALUES
    (
      v_park, v_owner, 'Plans Smoke Park', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.18, 49.73), 4326)::public.geography,
      true, 'CAD', 1, 0, 'America/Vancouver', 'starter', 'pay_at_park'
    ),
    (
      v_pro_park, v_owner, 'Plans Smoke Pro Park', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.19, 49.74), 4326)::public.geography,
      true, 'CAD', 1, 0, 'America/Vancouver', 'pro', 'pay_at_park'
    ),
    (
      v_other_park, v_other_owner, 'Plans Smoke Other Park', 'Banff', 'AB', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-115.57, 51.18), 4326)::public.geography,
      true, 'CAD', 1, 0, 'America/Edmonton', 'starter', 'pay_at_park'
    )
  ON CONFLICT (id) DO UPDATE
    SET owner_id = EXCLUDED.owner_id,
        active = true,
        plan_code = EXCLUDED.plan_code,
        payment_mode = EXCLUDED.payment_mode,
        timezone = EXCLUDED.timezone;

  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, min_stay_nights, stay_mode
  ) VALUES
    (v_site, v_park, 'PL-RATE', v_rv_type, 50, '{}'::jsonb, 6, 'BACK_IN', 40, 1, 'nightly'),
    (v_site_min, v_park, 'PL-MIN', v_rv_type, 10, '{}'::jsonb, 6, 'BACK_IN', 40, 1, 'nightly'),
    (v_site_pro, v_pro_park, 'PL-PRO', v_rv_type, 50, '{}'::jsonb, 6, 'BACK_IN', 40, 1, 'nightly'),
    (v_site_admin, v_park, 'PL-ADMIN', v_rv_type, 50, '{}'::jsonb, 6, 'BACK_IN', 40, 1, 'nightly'),
    (v_site_platform, v_park, 'PL-PLAT', v_rv_type, 50, '{}'::jsonb, 6, 'BACK_IN', 40, 1, 'nightly'),
    (v_site_rebook, v_park, 'PL-REBOOK', v_rv_type, 50, '{}'::jsonb, 6, 'BACK_IN', 40, 1, 'nightly'),
    (v_other_site, v_other_park, 'PL-OTHER', v_rv_type, 50, '{}'::jsonb, 6, 'BACK_IN', 40, 1, 'nightly')
  ON CONFLICT (id) DO UPDATE
    SET campground_id = EXCLUDED.campground_id,
        price_per_night_base = EXCLUDED.price_per_night_base,
        stay_mode = EXCLUDED.stay_mode;

  owner_jwt := json_build_object('sub', v_owner::text, 'role', 'authenticated')::text;
  other_owner_jwt := json_build_object('sub', v_other_owner::text, 'role', 'authenticated')::text;
  guest_jwt := json_build_object('sub', v_guest::text, 'role', 'authenticated')::text;
  other_guest_jwt := json_build_object('sub', v_other_guest::text, 'role', 'authenticated')::text;
  admin_jwt := json_build_object('sub', v_admin::text, 'role', 'authenticated')::text;
  platform_jwt := json_build_object('sub', v_platform::text, 'role', 'authenticated')::text;

  SELECT t.payment_mode, t.commission_percent, t.minimum_fee, t.plan_code
    INTO v_terms_mode, v_terms_percent, v_terms_min, v_plan
  FROM public.get_campground_booking_terms(v_park) AS t;
  IF v_terms_mode IS DISTINCT FROM 'pay_at_park'
     OR v_plan IS DISTINCT FROM 'starter'
     OR v_terms_percent IS DISTINCT FROM 12
     OR v_terms_min IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION 'starter booking terms want pay_at_park/starter/12/4, got %/%/%/%',
      v_terms_mode, v_plan, v_terms_percent, v_terms_min;
  END IF;
  SELECT t.plan_code, t.commission_percent
    INTO v_plan, v_terms_percent
  FROM public.get_campground_booking_terms(v_pro_park) AS t;
  IF v_plan IS DISTINCT FROM 'pro' OR v_terms_percent IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'pro booking terms want pro/0, got %/%', v_plan, v_terms_percent;
  END IF;

  v_in := (timezone('America/Vancouver', now()))::date + 21;
  v_out := v_in + 2;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT c.id, c.total_price INTO v_booking, v_total
  FROM public.create_booking(v_site, v_in, v_out, NULL, 2) AS c;
  EXECUTE 'RESET ROLE';

  SELECT b.commission_amount, b.deposit_amount, b.amount_due_at_park, b.plan_code
    INTO v_commission, v_deposit, v_due, v_plan
  FROM public.bookings AS b
  WHERE b.id = v_booking;
  IF v_total IS DISTINCT FROM 100
     OR v_commission IS DISTINCT FROM 12
     OR v_deposit IS DISTINCT FROM 12
     OR v_due IS DISTINCT FROM 88
     OR v_plan IS DISTINCT FROM 'starter' THEN
    RAISE EXCEPTION 'starter pay-at-park amounts want 100/12/12/88 starter, got %/%/%/% %',
      v_total, v_commission, v_deposit, v_due, v_plan;
  END IF;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT c.id, c.total_price INTO v_min_booking, v_total
  FROM public.create_booking(v_site_min, v_in, v_out, NULL, 2) AS c;
  EXECUTE 'RESET ROLE';
  SELECT b.commission_amount, b.deposit_amount, b.amount_due_at_park
    INTO v_commission, v_deposit, v_due
  FROM public.bookings AS b
  WHERE b.id = v_min_booking;
  IF v_total IS DISTINCT FROM 20
     OR v_commission IS DISTINCT FROM 4
     OR v_deposit IS DISTINCT FROM 4
     OR v_due IS DISTINCT FROM 16 THEN
    RAISE EXCEPTION 'minimum-fee pay-at-park amounts want 20/4/4/16, got %/%/%/%',
      v_total, v_commission, v_deposit, v_due;
  END IF;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT c.id INTO v_pro_booking
  FROM public.create_booking(v_site_pro, v_in, v_out, NULL, 2) AS c;
  EXECUTE 'RESET ROLE';
  SELECT b.deposit_amount, b.amount_due_at_park, b.plan_code
    INTO v_deposit, v_due, v_plan
  FROM public.bookings AS b
  WHERE b.id = v_pro_booking;
  IF v_deposit IS DISTINCT FROM 0
     OR v_due IS DISTINCT FROM 100
     OR v_plan IS DISTINCT FROM 'pro' THEN
    RAISE EXCEPTION 'pro pay-at-park want deposit 0 due 100, got %/% %',
      v_deposit, v_due, v_plan;
  END IF;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  PERFORM * FROM public.confirm_pay_at_park_booking(v_pro_booking);
  EXECUTE 'RESET ROLE';
  SELECT bs.name INTO v_status
  FROM public.bookings AS b
  JOIN public.booking_statuses AS bs ON bs.id = b.status_id
  WHERE b.id = v_pro_booking;
  IF v_status IS DISTINCT FROM 'confirmed' THEN
    RAISE EXCEPTION 'pro confirm want confirmed, got %', v_status;
  END IF;

  UPDATE public.bookings
  SET status_id = v_confirmed_id, hold_expires_at = NULL, updated_at = clock_timestamp()
  WHERE id IN (v_booking, v_min_booking);

  -- Guest cannot mark.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  BEGIN
    PERFORM * FROM public.mark_pay_at_park_booking(v_booking, 'no_show');
    RAISE EXCEPTION 'guest must not mark no_show';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      IF SQLERRM LIKE 'guest must not mark no_show%' THEN
        RAISE;
      END IF;
      IF SQLSTATE IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'guest mark want 42501, got % %', SQLSTATE, SQLERRM;
      END IF;
  END;

  -- Other park owner cannot mark.
  PERFORM set_config('request.jwt.claims', other_owner_jwt, true);
  BEGIN
    PERFORM * FROM public.mark_pay_at_park_booking(v_booking, 'paid_at_park');
    RAISE EXCEPTION 'other owner must not mark';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      IF SQLERRM LIKE 'other owner must not mark%' THEN
        RAISE;
      END IF;
      IF SQLSTATE IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'other owner mark want 42501, got % %', SQLSTATE, SQLERRM;
      END IF;
  END;

  -- Park owner can mark paid at park.
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  PERFORM * FROM public.mark_pay_at_park_booking(v_booking, 'paid_at_park');
  EXECUTE 'RESET ROLE';
  IF (
    SELECT b.paid_at_park_at IS NULL
    FROM public.bookings AS b
    WHERE b.id = v_booking
  ) THEN
    RAISE EXCEPTION 'owner paid_at_park did not stamp paid_at_park_at';
  END IF;

  -- A future stay cannot be marked no_show, and a paid stay cannot either.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  BEGIN
    PERFORM * FROM public.mark_pay_at_park_booking(v_booking, 'no_show');
    RAISE EXCEPTION 'paid booking must not become no_show';
  EXCEPTION
    WHEN OTHERS THEN
      IF SQLERRM LIKE 'paid booking must not become no_show%' THEN
        RAISE;
      END IF;
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF err_detail IS DISTINCT FROM 'already_paid_at_park' THEN
        RAISE EXCEPTION 'paid no_show want already_paid_at_park, got % %',
          SQLSTATE, err_detail;
      END IF;
  END;
  EXECUTE 'RESET ROLE';

  -- Support admin can mark no_show on another booking, once check-in has arrived.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT c.id INTO v_admin_booking
  FROM public.create_booking(v_site_admin, v_in, v_out, NULL, 2) AS c;
  EXECUTE 'RESET ROLE';
  UPDATE public.bookings
  SET status_id = v_confirmed_id, hold_expires_at = NULL
  WHERE id = v_admin_booking;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', admin_jwt, true);
  BEGIN
    PERFORM * FROM public.mark_pay_at_park_booking(v_admin_booking, 'no_show');
    RAISE EXCEPTION 'future no_show must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      IF SQLERRM LIKE 'future no_show must be rejected%' THEN
        RAISE;
      END IF;
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF err_detail IS DISTINCT FROM 'before_check_in' THEN
        RAISE EXCEPTION 'future no_show want before_check_in, got % %',
          SQLSTATE, err_detail;
      END IF;
  END;
  EXECUTE 'RESET ROLE';

  v_today := (timezone('America/Vancouver', now()))::date;
  UPDATE public.bookings
  SET check_in = v_today, check_out = v_today + 2
  WHERE id = v_admin_booking;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', admin_jwt, true);
  PERFORM * FROM public.mark_pay_at_park_booking(v_admin_booking, 'no_show');
  EXECUTE 'RESET ROLE';
  SELECT bs.name INTO v_status
  FROM public.bookings AS b
  JOIN public.booking_statuses AS bs ON bs.id = b.status_id
  WHERE b.id = v_admin_booking;
  IF v_status IS DISTINCT FROM 'no_show' THEN
    RAISE EXCEPTION 'admin no_show want no_show, got %', v_status;
  END IF;

  -- Platform admin can mark no_show, which frees the nights.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT c.id INTO v_platform_booking
  FROM public.create_booking(v_site_platform, v_in, v_out, NULL, 2) AS c;
  SELECT c.id INTO v_rebook
  FROM public.create_booking(v_site_rebook, v_in, v_out, NULL, 2) AS c;
  EXECUTE 'RESET ROLE';
  UPDATE public.bookings
  SET status_id = v_confirmed_id, hold_expires_at = NULL
  WHERE id IN (v_platform_booking, v_rebook);
  UPDATE public.bookings
  SET check_in = v_today, check_out = v_today + 2
  WHERE id IN (v_platform_booking, v_rebook);

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', platform_jwt, true);
  PERFORM * FROM public.mark_pay_at_park_booking(v_rebook, 'no_show');
  EXECUTE 'RESET ROLE';

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', other_guest_jwt, true);
  SELECT c.id INTO v_other_booking
  FROM public.create_booking(v_site_rebook, v_today, v_today + 2, NULL, 2) AS c;
  EXECUTE 'RESET ROLE';
  IF v_other_booking IS NULL THEN
    RAISE EXCEPTION 'no_show did not free remaining nights';
  END IF;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', platform_jwt, true);
  PERFORM * FROM public.mark_pay_at_park_booking(v_platform_booking, 'no_show');

  -- Platform admin can update plan fees and refund rules.
  BEGIN
    UPDATE public.owner_plan_fees
    SET commission_percent = 0, minimum_fee = 4
    WHERE plan_code = 'pro' AND currency = 'CAD';
    RAISE EXCEPTION 'zero commission with a minimum must be rejected';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
    WHEN OTHERS THEN
      IF SQLERRM LIKE 'zero commission with a minimum must be rejected%' THEN
        RAISE;
      END IF;
      RAISE;
  END;
  UPDATE public.owner_plan_fees
  SET monthly_fee = 31, updated_at = clock_timestamp()
  WHERE plan_code = 'standard' AND currency = 'CAD';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'platform admin fee update want 1 row, got %', v_n;
  END IF;
  UPDATE public.deposit_refund_rules
  SET grace_hours = 12, updated_at = clock_timestamp()
  WHERE country = 'CA';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'platform admin refund rule update want 1 row, got %', v_n;
  END IF;

  -- Owner cannot change plan fees. Park plan freeze is the platform-fields
  -- trigger; sql-smoke connects as postgres, which that trigger treats as a
  -- trusted writer, so this suite checks the trigger source instead.
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  UPDATE public.owner_plan_fees
  SET monthly_fee = 1
  WHERE plan_code = 'starter' AND currency = 'CAD';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'owner must not update plan fees';
  END IF;
  IF pg_get_functiondef('public.campgrounds_protect_platform_fields()'::regprocedure)
       NOT LIKE '%NEW.plan_code IS DISTINCT FROM OLD.plan_code%'
     OR pg_get_functiondef('public.campgrounds_protect_platform_fields()'::regprocedure)
       NOT LIKE '%NEW.payment_mode IS DISTINCT FROM OLD.payment_mode%' THEN
    RAISE EXCEPTION 'platform field trigger must freeze plan_code and payment_mode';
  END IF;

  -- Park cancel flags the deposit refundable.
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  PERFORM * FROM public.park_cancel_confirmed_booking(v_min_booking, 'weather');
  EXECUTE 'RESET ROLE';
  IF (
    SELECT b.deposit_refund_due IS NOT TRUE
    FROM public.bookings AS b
    WHERE b.id = v_min_booking
  ) THEN
    RAISE EXCEPTION 'park cancel must flag deposit refundable';
  END IF;
END;
$smoke$;

ROLLBACK;

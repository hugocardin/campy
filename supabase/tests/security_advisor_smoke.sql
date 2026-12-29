-- Security advisor smoke (#198).
--
-- Asserts the remaining advisor-flagged helpers have a locked search_path on
-- every overload, that campground_text_matches was dropped after the search
-- RPCs inlined the same predicate, that those RPCs still find parks, that
-- anon cannot EXECUTE current_user_role_code(), that guest search /
-- v_campgrounds still load as anon, and that anon / authenticated cannot
-- EXECUTE release_expired_seasonal_renewal_holds,
-- _campy_cancel_deposit_refundable,
-- release_expired_seasonal_renewal_holds_for_site,
-- seasonal_effective_rate, campground_local_date, campy_plan_commission,
-- campy_booking_payment_amounts, seasonal_renewal_hold_is_live, or
-- seasonal_window_is_free while service_role still can. A catalog check
-- fails if any other public SECURITY DEFINER function, excluding trigger
-- returns, is executable by anon or authenticated outside the allowlist.
-- Seeds rows inside one transaction, then ROLLBACKs.
--
-- Run via: npm run test:sql-smoke  (= sequential *_smoke.sql on the local fixture)
-- Do not run against the shared/live Supabase project.

BEGIN;

DO $smoke$
DECLARE
  v_owner uuid := 'a1980001-0000-4000-8000-000000000001';
  v_admin uuid := 'a1980001-0000-4000-8000-000000000002';
  v_guest uuid := 'a1980001-0000-4000-8000-000000000003';
  v_park uuid := 'a1980001-0000-4000-8000-000000000010';
  v_site uuid := 'a1980001-0000-4000-8000-000000000021';
  v_site_cancel uuid := 'a1980001-0000-4000-8000-000000000022';
  v_booking uuid;
  v_refundable boolean;
  v_rate numeric;
  v_local_date date;
  v_hold_live boolean;
  v_window_free boolean;
  v_commission numeric;
  v_deposit numeric;
  v_due numeric;
  v_user_role_id integer;
  v_guest_jwt text;

  v_owner_role_id integer;
  v_admin_role_id integer;
  v_site_type_id integer;
  v_pending_id integer;
  v_confirmed_id integer;

  owner_jwt text;
  admin_jwt text;
  anon_jwt text := json_build_object('role', 'anon')::text;

  v_cfg text[];
  v_role text;
  v_n bigint;
  v_reply text;
  v_desc text;
  v_active boolean;
  v_updated timestamptz;
  v_name text;
  v_unlocked text;
  err_state text;
  err_msg text;
BEGIN
  SELECT ur.id INTO v_owner_role_id FROM public.user_roles AS ur WHERE ur.code = 'owner';
  SELECT ur.id INTO v_admin_role_id FROM public.user_roles AS ur WHERE ur.code = 'platform_admin';
  SELECT ur.id INTO v_user_role_id FROM public.user_roles AS ur WHERE ur.code = 'user';
  SELECT st.id INTO v_site_type_id FROM public.site_types AS st WHERE st.code = 'RV' LIMIT 1;
  SELECT bs.id INTO v_pending_id FROM public.booking_statuses AS bs WHERE bs.name = 'pending';
  SELECT bs.id INTO v_confirmed_id FROM public.booking_statuses AS bs WHERE bs.name = 'confirmed';

  IF v_owner_role_id IS NULL OR v_admin_role_id IS NULL OR v_user_role_id IS NULL THEN
    RAISE EXCEPTION 'user_roles missing owner/platform_admin/user';
  END IF;
  IF v_site_type_id IS NULL THEN
    RAISE EXCEPTION 'site_types missing RV';
  END IF;
  IF v_pending_id IS NULL OR v_confirmed_id IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing pending/confirmed';
  END IF;

  EXECUTE 'RESET ROLE';
  EXECUTE 'RESET SESSION AUTHORIZATION';
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO auth.users (id, email) VALUES
    (v_owner, 'security-advisor-smoke-owner@example.com'),
    (v_admin, 'security-advisor-smoke-admin@example.com'),
    (v_guest, 'security-advisor-smoke-guest@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_owner, v_owner_role_id, 'Security Advisor Smoke Owner', 'security-advisor-smoke-owner@example.com'),
    (v_admin, v_admin_role_id, 'Security Advisor Smoke Admin', 'security-advisor-smoke-admin@example.com'),
    (v_guest, v_user_role_id, 'Security Advisor Smoke Guest', 'security-advisor-smoke-guest@example.com')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        deleted_at = NULL;

  INSERT INTO public.campgrounds (
    id, owner_id, name, city, province, country, location, active,
    currency, commission_type_id, commission_value, description
  ) VALUES (
    v_park, v_owner, 'Advisor Smoke Park', 'Squamish', 'BC', 'CA',
    public.ST_SetSRID(public.ST_MakePoint(-123.15, 49.70), 4326)::public.geography,
    true, 'CAD', 1, 0, 'Advisor smoke park'
  )
  ON CONFLICT (id) DO UPDATE
    SET owner_id = EXCLUDED.owner_id,
        active = true,
        description = EXCLUDED.description;

  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    max_guests, driveway_type, max_rig_length
  ) VALUES
    (v_site, v_park, 'ADV-1', v_site_type_id, 40, 4, 'BACK_IN', 40),
    (v_site_cancel, v_park, 'ADV-2', v_site_type_id, 40, 4, 'BACK_IN', 40)
  ON CONFLICT (id) DO UPDATE
    SET price_per_night_base = EXCLUDED.price_per_night_base;

  owner_jwt := json_build_object('sub', v_owner::text, 'role', 'authenticated')::text;
  admin_jwt := json_build_object('sub', v_admin::text, 'role', 'authenticated')::text;
  v_guest_jwt := json_build_object('sub', v_guest::text, 'role', 'authenticated')::text;

  -- -------------------------------------------------------------------------
  -- Locked search_path on exact signatures, and no unlocked overload remains.
  -- -------------------------------------------------------------------------
  SELECT p.proconfig INTO v_cfg
  FROM pg_proc AS p
  WHERE p.oid = 'public._campy_booking_status_id(text)'::regprocedure;
  IF v_cfg IS NULL OR NOT EXISTS (
    SELECT 1 FROM unnest(v_cfg) AS cfg WHERE cfg IN ('search_path=', 'search_path=""')
  ) THEN
    RAISE EXCEPTION '_campy_booking_status_id(text) search_path not locked, got %', v_cfg;
  END IF;

  SELECT p.proconfig INTO v_cfg
  FROM pg_proc AS p
  WHERE p.oid = 'public._campy_normalize_owner_reply(text)'::regprocedure;
  IF v_cfg IS NULL OR NOT EXISTS (
    SELECT 1 FROM unnest(v_cfg) AS cfg WHERE cfg IN ('search_path=', 'search_path=""')
  ) THEN
    RAISE EXCEPTION '_campy_normalize_owner_reply(text) search_path not locked, got %', v_cfg;
  END IF;

  SELECT p.proconfig INTO v_cfg
  FROM pg_proc AS p
  WHERE p.oid = 'public.update_timestamp()'::regprocedure;
  IF v_cfg IS NULL OR NOT EXISTS (
    SELECT 1 FROM unnest(v_cfg) AS cfg WHERE cfg IN ('search_path=', 'search_path=""')
  ) THEN
    RAISE EXCEPTION 'update_timestamp() search_path not locked, got %', v_cfg;
  END IF;

  SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text)
  INTO v_unlocked
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname IN (
      '_campy_booking_status_id',
      '_campy_normalize_owner_reply',
      'update_timestamp'
    )
    AND NOT EXISTS (
      SELECT 1
      FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS cfg
      WHERE cfg IN ('search_path=', 'search_path=""')
    );
  IF v_unlocked IS NOT NULL THEN
    RAISE EXCEPTION 'unlocked search_path overload remains: %', v_unlocked;
  END IF;
  RAISE NOTICE 'ok locked helpers have exact signatures and no unlocked overload';

  IF to_regprocedure('public.campground_text_matches(text,text,text,text,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'campground_text_matches should be dropped after inlining';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'campground_text_matches'
  ) THEN
    RAISE EXCEPTION 'campground_text_matches overload remains after drop';
  END IF;

  IF pg_get_functiondef(
       'public.search_campgrounds(text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,date,date,integer,integer,smallint[],integer,text)'::regprocedure
     ) ILIKE '%campground_text_matches%'
     OR pg_get_functiondef(
       'public.search_campgrounds_near(double precision,double precision,double precision,text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,date,date,integer,integer,smallint[],integer,text)'::regprocedure
     ) ILIKE '%campground_text_matches%'
     OR pg_get_functiondef('public.suggest_campgrounds(text,integer)'::regprocedure)
          ILIKE '%campground_text_matches%' THEN
    RAISE EXCEPTION 'search RPCs must inline text match and not call campground_text_matches';
  END IF;

  SELECT p.proconfig INTO v_cfg
  FROM pg_proc AS p
  WHERE p.oid = 'public.search_campgrounds(text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,date,date,integer,integer,smallint[],integer,text)'::regprocedure;
  IF v_cfg IS NULL OR NOT EXISTS (
    SELECT 1 FROM unnest(v_cfg) AS cfg WHERE cfg IN ('search_path=', 'search_path=""')
  ) THEN
    RAISE EXCEPTION 'search_campgrounds search_path not locked, got %', v_cfg;
  END IF;
  SELECT p.proconfig INTO v_cfg
  FROM pg_proc AS p
  WHERE p.oid = 'public.search_campgrounds_near(double precision,double precision,double precision,text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,date,date,integer,integer,smallint[],integer,text)'::regprocedure;
  IF v_cfg IS NULL OR NOT EXISTS (
    SELECT 1 FROM unnest(v_cfg) AS cfg WHERE cfg IN ('search_path=', 'search_path=""')
  ) THEN
    RAISE EXCEPTION 'search_campgrounds_near search_path not locked, got %', v_cfg;
  END IF;
  SELECT p.proconfig INTO v_cfg
  FROM pg_proc AS p
  WHERE p.oid = 'public.suggest_campgrounds(text,integer)'::regprocedure;
  IF v_cfg IS NULL OR NOT EXISTS (
    SELECT 1 FROM unnest(v_cfg) AS cfg WHERE cfg IN ('search_path=', 'search_path=""')
  ) THEN
    RAISE EXCEPTION 'suggest_campgrounds search_path not locked, got %', v_cfg;
  END IF;
  RAISE NOTICE 'ok search RPCs inline text match and keep locked search_path';

  -- -------------------------------------------------------------------------
  -- Remaining locked helpers still work.
  -- -------------------------------------------------------------------------
  IF public._campy_booking_status_id('pending') IS DISTINCT FROM v_pending_id
     OR public._campy_booking_status_id('confirmed') IS DISTINCT FROM v_confirmed_id THEN
    RAISE EXCEPTION '_campy_booking_status_id lookup mismatch';
  END IF;

  v_reply := public._campy_normalize_owner_reply(E'  hello\r\nworld  ');
  IF v_reply IS DISTINCT FROM E'hello\nworld' THEN
    RAISE EXCEPTION '_campy_normalize_owner_reply CRLF normalize failed, got %', v_reply;
  END IF;
  IF public._campy_normalize_owner_reply(U&'\200B') IS NOT NULL THEN
    RAISE EXCEPTION '_campy_normalize_owner_reply ZWSP-only must be NULL';
  END IF;

  CREATE TEMP TABLE security_advisor_ts (
    id integer PRIMARY KEY,
    updated_at timestamptz NOT NULL
  ) ON COMMIT DROP;
  INSERT INTO security_advisor_ts (id, updated_at)
  VALUES (1, timestamptz '2000-01-01 00:00:00+00');
  CREATE TRIGGER security_advisor_ts_trg
    BEFORE UPDATE ON security_advisor_ts
    FOR EACH ROW
    EXECUTE FUNCTION public.update_timestamp();
  UPDATE security_advisor_ts SET id = id WHERE id = 1;
  SELECT t.updated_at INTO v_updated FROM security_advisor_ts AS t WHERE t.id = 1;
  IF v_updated IS NULL OR v_updated <= timestamptz '2000-01-01 00:00:00+00' THEN
    RAISE EXCEPTION 'update_timestamp trigger did not stamp updated_at, got %', v_updated;
  END IF;
  RAISE NOTICE 'ok locked helpers still return expected results';

  -- -------------------------------------------------------------------------
  -- current_user_role_code: anon EXECUTE revoked; authenticated still works.
  -- -------------------------------------------------------------------------
  IF has_function_privilege('anon', 'public.current_user_role_code()', 'execute') THEN
    RAISE EXCEPTION 'anon must not have EXECUTE on current_user_role_code';
  END IF;
  IF NOT has_function_privilege(
       'authenticated', 'public.current_user_role_code()', 'execute'
     ) THEN
    RAISE EXCEPTION 'authenticated must keep EXECUTE on current_user_role_code';
  END IF;
  IF NOT has_function_privilege(
       'service_role', 'public.current_user_role_code()', 'execute'
     ) THEN
    RAISE EXCEPTION 'service_role must keep EXECUTE on current_user_role_code';
  END IF;

  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);
  BEGIN
    PERFORM public.current_user_role_code();
    RAISE EXCEPTION 'anon current_user_role_code must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'anon current_user_role_code want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  -- Guest catalog still loads without anon EXECUTE on the role helper.
  SELECT count(*) INTO v_n FROM public.v_campgrounds AS v WHERE v.id = v_park;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'anon v_campgrounds must still return the active smoke park, got %', v_n;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.search_campgrounds(
    q := 'Advisor Smoke',
    result_limit := 20
  ) AS s
  WHERE s.id = v_park;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'anon search_campgrounds text match must still find the smoke park, got %', v_n;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.search_campgrounds_near(
    lat := 49.70,
    lng := -123.15,
    radius_m := 50000,
    q := 'Advisor Smoke',
    result_limit := 20
  ) AS s
  WHERE s.id = v_park;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'anon search_campgrounds_near text match must still find the smoke park, got %', v_n;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.suggest_campgrounds(q := 'Advisor Smoke', result_limit := 8) AS s
  WHERE s.id = v_park;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'anon suggest_campgrounds text match must still find the smoke park, got %', v_n;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.search_campgrounds(
    q := 'zzzzzz unmatched advisor',
    result_limit := 20
  ) AS s
  WHERE s.id = v_park;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'anon search_campgrounds must miss an unrelated query, got %', v_n;
  END IF;
  RAISE NOTICE 'ok anon guest reads still work after role-helper revoke';

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  v_role := public.current_user_role_code();
  IF v_role IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'owner current_user_role_code want owner, got %', v_role;
  END IF;

  SELECT count(*) INTO v_n FROM public.commission_types;
  IF v_n < 1 THEN
    RAISE EXCEPTION 'owner must still read commission_types via current_user_role_code RLS';
  END IF;
  RAISE NOTICE 'ok authenticated role helper and commission_types RLS';

  -- -------------------------------------------------------------------------
  -- restrict_campground_updates still calls the helper after the anon revoke.
  -- SESSION AUTHORIZATION so session_user is not the trusted postgres writer.
  -- -------------------------------------------------------------------------
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL SESSION AUTHORIZATION authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);

  UPDATE public.campgrounds
  SET description = 'Advisor smoke owner edit'
  WHERE id = v_park;
  SELECT c.description INTO v_desc FROM public.campgrounds AS c WHERE c.id = v_park;
  IF v_desc IS DISTINCT FROM 'Advisor smoke owner edit' THEN
    RAISE EXCEPTION 'owner description update should succeed, got %', v_desc;
  END IF;

  BEGIN
    UPDATE public.campgrounds SET active = false WHERE id = v_park;
    RAISE EXCEPTION 'owner must not change campground active';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg NOT LIKE '%platform_admin%' THEN
        RAISE EXCEPTION 'owner active change want platform_admin guard, got % / %', err_state, err_msg;
      END IF;
  END;

  EXECUTE 'RESET SESSION AUTHORIZATION';
  EXECUTE 'SET LOCAL SESSION AUTHORIZATION authenticated';
  PERFORM set_config('request.jwt.claims', admin_jwt, true);
  UPDATE public.campgrounds
  SET active = false
  WHERE id = v_park;
  SELECT c.name, c.active INTO v_name, v_active
  FROM public.campgrounds AS c WHERE c.id = v_park;
  IF v_active IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'platform_admin active update should succeed, got % / %', v_name, v_active;
  END IF;

  UPDATE public.campgrounds
  SET active = true
  WHERE id = v_park;

  EXECUTE 'RESET SESSION AUTHORIZATION';
  PERFORM set_config('request.jwt.claims', '', true);
  RAISE NOTICE 'ok restrict_campground_updates still enforces platform_admin';

  -- -------------------------------------------------------------------------
  -- Server-only helpers: anon and authenticated cannot EXECUTE; service_role
  -- and the owner still can. Guest cancel still works through the DEFINER RPC.
  -- -------------------------------------------------------------------------
  IF has_function_privilege(
       'anon',
       'public.release_expired_seasonal_renewal_holds(integer)',
       'execute'
     )
     OR has_function_privilege(
       'authenticated',
       'public.release_expired_seasonal_renewal_holds(integer)',
       'execute'
     ) THEN
    RAISE EXCEPTION 'anon and authenticated must not EXECUTE release_expired_seasonal_renewal_holds';
  END IF;
  IF NOT has_function_privilege(
       'service_role',
       'public.release_expired_seasonal_renewal_holds(integer)',
       'execute'
     ) THEN
    RAISE EXCEPTION 'service_role must keep EXECUTE on release_expired_seasonal_renewal_holds';
  END IF;

  IF has_function_privilege(
       'anon',
       'public._campy_cancel_deposit_refundable(public.bookings, text)',
       'execute'
     )
     OR has_function_privilege(
       'authenticated',
       'public._campy_cancel_deposit_refundable(public.bookings, text)',
       'execute'
     ) THEN
    RAISE EXCEPTION 'anon and authenticated must not EXECUTE _campy_cancel_deposit_refundable';
  END IF;
  IF NOT has_function_privilege(
       'service_role',
       'public._campy_cancel_deposit_refundable(public.bookings, text)',
       'execute'
     ) THEN
    RAISE EXCEPTION 'service_role must keep EXECUTE on _campy_cancel_deposit_refundable';
  END IF;

  IF has_function_privilege(
       'anon',
       'public.release_expired_seasonal_renewal_holds_for_site(uuid)',
       'execute'
     )
     OR has_function_privilege(
       'authenticated',
       'public.release_expired_seasonal_renewal_holds_for_site(uuid)',
       'execute'
     ) THEN
    RAISE EXCEPTION 'anon and authenticated must not EXECUTE release_expired_seasonal_renewal_holds_for_site';
  END IF;
  IF NOT has_function_privilege(
       'service_role',
       'public.release_expired_seasonal_renewal_holds_for_site(uuid)',
       'execute'
     ) THEN
    RAISE EXCEPTION 'service_role must keep EXECUTE on release_expired_seasonal_renewal_holds_for_site';
  END IF;

  IF has_function_privilege(
       'anon',
       'public.seasonal_effective_rate(uuid, uuid)',
       'execute'
     )
     OR has_function_privilege(
       'authenticated',
       'public.seasonal_effective_rate(uuid, uuid)',
       'execute'
     ) THEN
    RAISE EXCEPTION 'anon and authenticated must not EXECUTE seasonal_effective_rate';
  END IF;
  IF NOT has_function_privilege(
       'service_role',
       'public.seasonal_effective_rate(uuid, uuid)',
       'execute'
     ) THEN
    RAISE EXCEPTION 'service_role must keep EXECUTE on seasonal_effective_rate';
  END IF;

  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);
  BEGIN
    PERFORM public.release_expired_seasonal_renewal_holds(1);
    RAISE EXCEPTION 'anon release_expired_seasonal_renewal_holds must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'anon release_expired_seasonal_renewal_holds must be denied%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'anon release_expired_seasonal_renewal_holds want 42501, got % / %',
          err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM public._campy_cancel_deposit_refundable(NULL::public.bookings, 'guest');
    RAISE EXCEPTION 'anon _campy_cancel_deposit_refundable must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'anon _campy_cancel_deposit_refundable must be denied%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'anon _campy_cancel_deposit_refundable want 42501, got % / %',
          err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM public.release_expired_seasonal_renewal_holds_for_site(v_site);
    RAISE EXCEPTION 'anon release_expired_seasonal_renewal_holds_for_site must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'anon release_expired_seasonal_renewal_holds_for_site must be denied%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'anon release_expired_seasonal_renewal_holds_for_site want 42501, got % / %',
          err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM public.seasonal_effective_rate(v_site, v_site);
    RAISE EXCEPTION 'anon seasonal_effective_rate must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'anon seasonal_effective_rate must be denied%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'anon seasonal_effective_rate want 42501, got % / %',
          err_state, err_msg;
      END IF;
  END;

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', v_guest_jwt, true);
  BEGIN
    PERFORM public.release_expired_seasonal_renewal_holds(1);
    RAISE EXCEPTION 'authenticated release_expired_seasonal_renewal_holds must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'authenticated release_expired_seasonal_renewal_holds must be denied%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'authenticated release_expired_seasonal_renewal_holds want 42501, got % / %',
          err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM public._campy_cancel_deposit_refundable(NULL::public.bookings, 'guest');
    RAISE EXCEPTION 'authenticated _campy_cancel_deposit_refundable must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'authenticated _campy_cancel_deposit_refundable must be denied%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'authenticated _campy_cancel_deposit_refundable want 42501, got % / %',
          err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM public.release_expired_seasonal_renewal_holds_for_site(v_site);
    RAISE EXCEPTION 'authenticated release_expired_seasonal_renewal_holds_for_site must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'authenticated release_expired_seasonal_renewal_holds_for_site must be denied%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'authenticated release_expired_seasonal_renewal_holds_for_site want 42501, got % / %',
          err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM public.seasonal_effective_rate(v_site, v_site);
    RAISE EXCEPTION 'authenticated seasonal_effective_rate must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'authenticated seasonal_effective_rate must be denied%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'authenticated seasonal_effective_rate want 42501, got % / %',
          err_state, err_msg;
      END IF;
  END;

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE service_role';
  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('role', 'service_role')::text,
    true
  );
  SELECT public.release_expired_seasonal_renewal_holds(1) INTO v_n;
  IF v_n IS NULL OR v_n < 0 THEN
    RAISE EXCEPTION 'service_role release_expired_seasonal_renewal_holds want a count, got %', v_n;
  END IF;
  SELECT public._campy_cancel_deposit_refundable(NULL::public.bookings, 'guest')
    INTO v_refundable;
  IF v_refundable IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'service_role _campy_cancel_deposit_refundable want false for empty booking, got %',
      v_refundable;
  END IF;
  PERFORM public.release_expired_seasonal_renewal_holds_for_site(v_site);
  SELECT public.seasonal_effective_rate(v_site, v_site) INTO v_rate;

  EXECUTE 'RESET ROLE';
  SELECT public.release_expired_seasonal_renewal_holds(1) INTO v_n;
  IF v_n IS NULL OR v_n < 0 THEN
    RAISE EXCEPTION 'owner release_expired_seasonal_renewal_holds want a count, got %', v_n;
  END IF;
  PERFORM public.release_expired_seasonal_renewal_holds_for_site(v_site);
  SELECT public.seasonal_effective_rate(v_site, v_site) INTO v_rate;
  RAISE NOTICE 'ok server-only helpers deny anon/authenticated and allow service_role';

  -- Guest seasonal view is SECURITY DEFINER and calls seasonal_effective_rate
  -- as the owner, so anon can still load it after the helper revoke.
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);
  PERFORM * FROM public.list_guest_campground_seasonal(v_park);
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  RAISE NOTICE 'ok guest seasonal view still loads after rate helper revoke';

  -- -------------------------------------------------------------------------
  -- DEFINER-only helpers: anon and authenticated cannot EXECUTE; service_role
  -- and the owner still can. Nested DEFINER callers keep working.
  -- -------------------------------------------------------------------------
  IF has_function_privilege(
       'anon', 'public.campground_local_date(uuid)', 'execute'
     )
     OR has_function_privilege(
       'authenticated', 'public.campground_local_date(uuid)', 'execute'
     ) THEN
    RAISE EXCEPTION 'anon and authenticated must not EXECUTE campground_local_date';
  END IF;
  IF NOT has_function_privilege(
       'service_role', 'public.campground_local_date(uuid)', 'execute'
     ) THEN
    RAISE EXCEPTION 'service_role must keep EXECUTE on campground_local_date';
  END IF;

  IF has_function_privilege(
       'anon', 'public.campy_plan_commission(text,text,numeric)', 'execute'
     )
     OR has_function_privilege(
       'authenticated', 'public.campy_plan_commission(text,text,numeric)', 'execute'
     ) THEN
    RAISE EXCEPTION 'anon and authenticated must not EXECUTE campy_plan_commission';
  END IF;
  IF NOT has_function_privilege(
       'service_role', 'public.campy_plan_commission(text,text,numeric)', 'execute'
     ) THEN
    RAISE EXCEPTION 'service_role must keep EXECUTE on campy_plan_commission';
  END IF;

  IF has_function_privilege(
       'anon',
       'public.campy_booking_payment_amounts(text,text,numeric,text)',
       'execute'
     )
     OR has_function_privilege(
       'authenticated',
       'public.campy_booking_payment_amounts(text,text,numeric,text)',
       'execute'
     ) THEN
    RAISE EXCEPTION 'anon and authenticated must not EXECUTE campy_booking_payment_amounts';
  END IF;
  IF NOT has_function_privilege(
       'service_role',
       'public.campy_booking_payment_amounts(text,text,numeric,text)',
       'execute'
     ) THEN
    RAISE EXCEPTION 'service_role must keep EXECUTE on campy_booking_payment_amounts';
  END IF;

  IF has_function_privilege(
       'anon', 'public.seasonal_renewal_hold_is_live(uuid)', 'execute'
     )
     OR has_function_privilege(
       'authenticated', 'public.seasonal_renewal_hold_is_live(uuid)', 'execute'
     ) THEN
    RAISE EXCEPTION 'anon and authenticated must not EXECUTE seasonal_renewal_hold_is_live';
  END IF;
  IF NOT has_function_privilege(
       'service_role', 'public.seasonal_renewal_hold_is_live(uuid)', 'execute'
     ) THEN
    RAISE EXCEPTION 'service_role must keep EXECUTE on seasonal_renewal_hold_is_live';
  END IF;

  IF has_function_privilege(
       'anon', 'public.seasonal_window_is_free(uuid,date,date)', 'execute'
     )
     OR has_function_privilege(
       'authenticated', 'public.seasonal_window_is_free(uuid,date,date)', 'execute'
     ) THEN
    RAISE EXCEPTION 'anon and authenticated must not EXECUTE seasonal_window_is_free';
  END IF;
  IF NOT has_function_privilege(
       'service_role', 'public.seasonal_window_is_free(uuid,date,date)', 'execute'
     ) THEN
    RAISE EXCEPTION 'service_role must keep EXECUTE on seasonal_window_is_free';
  END IF;

  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);
  BEGIN
    PERFORM public.campground_local_date(v_park);
    RAISE EXCEPTION 'anon campground_local_date must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'anon campground_local_date must be denied%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'anon campground_local_date want 42501, got % / %',
          err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM public.campy_plan_commission('starter', 'CAD', 100);
    RAISE EXCEPTION 'anon campy_plan_commission must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'anon campy_plan_commission must be denied%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'anon campy_plan_commission want 42501, got % / %',
          err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM * FROM public.campy_booking_payment_amounts(
      'starter', 'CAD', 100, 'pay_at_park'
    );
    RAISE EXCEPTION 'anon campy_booking_payment_amounts must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'anon campy_booking_payment_amounts must be denied%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'anon campy_booking_payment_amounts want 42501, got % / %',
          err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM public.seasonal_renewal_hold_is_live(v_site);
    RAISE EXCEPTION 'anon seasonal_renewal_hold_is_live must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'anon seasonal_renewal_hold_is_live must be denied%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'anon seasonal_renewal_hold_is_live want 42501, got % / %',
          err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM public.seasonal_window_is_free(v_site, current_date, current_date + 1);
    RAISE EXCEPTION 'anon seasonal_window_is_free must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'anon seasonal_window_is_free must be denied%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'anon seasonal_window_is_free want 42501, got % / %',
          err_state, err_msg;
      END IF;
  END;

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', v_guest_jwt, true);
  BEGIN
    PERFORM public.campground_local_date(v_park);
    RAISE EXCEPTION 'authenticated campground_local_date must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'authenticated campground_local_date must be denied%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'authenticated campground_local_date want 42501, got % / %',
          err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM public.campy_plan_commission('starter', 'CAD', 100);
    RAISE EXCEPTION 'authenticated campy_plan_commission must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'authenticated campy_plan_commission must be denied%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'authenticated campy_plan_commission want 42501, got % / %',
          err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM * FROM public.campy_booking_payment_amounts(
      'starter', 'CAD', 100, 'pay_at_park'
    );
    RAISE EXCEPTION 'authenticated campy_booking_payment_amounts must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'authenticated campy_booking_payment_amounts must be denied%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'authenticated campy_booking_payment_amounts want 42501, got % / %',
          err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM public.seasonal_renewal_hold_is_live(v_site);
    RAISE EXCEPTION 'authenticated seasonal_renewal_hold_is_live must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'authenticated seasonal_renewal_hold_is_live must be denied%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'authenticated seasonal_renewal_hold_is_live want 42501, got % / %',
          err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM public.seasonal_window_is_free(v_site, current_date, current_date + 1);
    RAISE EXCEPTION 'authenticated seasonal_window_is_free must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'authenticated seasonal_window_is_free must be denied%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'authenticated seasonal_window_is_free want 42501, got % / %',
          err_state, err_msg;
      END IF;
  END;

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE service_role';
  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('role', 'service_role')::text,
    true
  );
  SELECT public.campground_local_date(v_park) INTO v_local_date;
  IF v_local_date IS NULL THEN
    RAISE EXCEPTION 'service_role campground_local_date want a date, got %', v_local_date;
  END IF;
  SELECT public.campy_plan_commission('starter', 'CAD', 100) INTO v_commission;
  IF v_commission IS DISTINCT FROM 12 THEN
    RAISE EXCEPTION 'service_role campy_plan_commission starter 100 CAD want 12, got %',
      v_commission;
  END IF;
  SELECT a.commission_amount, a.deposit_amount, a.amount_due_at_park
    INTO v_commission, v_deposit, v_due
  FROM public.campy_booking_payment_amounts(
    'starter', 'CAD', 100, 'pay_at_park'
  ) AS a;
  IF v_commission IS DISTINCT FROM 12
     OR v_deposit IS DISTINCT FROM 12
     OR v_due IS DISTINCT FROM 88 THEN
    RAISE EXCEPTION 'service_role campy_booking_payment_amounts want 12/12/88, got %/%/%',
      v_commission, v_deposit, v_due;
  END IF;
  SELECT public.seasonal_renewal_hold_is_live(v_site) INTO v_hold_live;
  IF v_hold_live IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'service_role seasonal_renewal_hold_is_live want false for a site id, got %',
      v_hold_live;
  END IF;
  SELECT public.seasonal_window_is_free(v_site, current_date, current_date + 1)
    INTO v_window_free;

  EXECUTE 'RESET ROLE';
  SELECT public.campground_local_date(v_park) INTO v_local_date;
  IF v_local_date IS NULL THEN
    RAISE EXCEPTION 'owner campground_local_date want a date, got %', v_local_date;
  END IF;
  SELECT public.campy_plan_commission('starter', 'CAD', 100) INTO v_commission;
  IF v_commission IS DISTINCT FROM 12 THEN
    RAISE EXCEPTION 'owner campy_plan_commission starter 100 CAD want 12, got %',
      v_commission;
  END IF;
  PERFORM public.seasonal_renewal_hold_is_live(v_site);
  PERFORM public.seasonal_window_is_free(v_site, current_date, current_date + 1);
  RAISE NOTICE 'ok DEFINER-only helpers deny anon/authenticated and allow service_role';

  -- seasonal_site_is_available and create_booking call the helpers as the
  -- owner, so guest seasonal availability and booking still work.
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);
  PERFORM public.seasonal_site_is_available(v_site, v_site);
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  PERFORM public.campground_has_shared_turnover_day(v_park);
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  RAISE NOTICE 'ok DEFINER callers still run after helper revoke';

  -- -------------------------------------------------------------------------
  -- Catalog guard: every public SECURITY DEFINER function that anon or
  -- authenticated can EXECUTE, excluding trigger returns and extension
  -- members, must be on the client-callable allowlist.
  -- Only add a signature after confirming the function enforces its own
  -- auth, is required by an RLS policy, or is an intentional client RPC.
  -- -------------------------------------------------------------------------
  SELECT string_agg(leaked.signature, ', ' ORDER BY leaked.signature)
  INTO v_unlocked
  FROM (
    SELECT p.oid::regprocedure::text AS signature
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef
      AND p.prorettype <> 'trigger'::regtype
      AND NOT EXISTS (
        SELECT 1
        FROM pg_depend AS d
        WHERE d.objid = p.oid
          AND d.classid = 'pg_proc'::regclass
          AND d.deptype = 'e'
      )
      AND (
        has_function_privilege('anon', p.oid, 'execute')
        OR has_function_privilege('authenticated', p.oid, 'execute')
      )
      AND p.oid <> ALL (ARRAY[
        -- RLS policy helpers. The calling role must keep EXECUTE.
        'public._campy_caller_is_live()'::regprocedure,
        'public.can_access_message_thread(uuid)'::regprocedure,
        'public.can_manage_campground(uuid)'::regprocedure,
        'public.can_manage_park_media_object(text)'::regprocedure,
        'public.can_manage_site(uuid)'::regprocedure,
        'public.can_moderate_campground_reviews(uuid)'::regprocedure,
        'public.current_user_role_code()'::regprocedure,
        'public.is_live_park_owner(uuid)'::regprocedure,
        'public.is_platform_admin()'::regprocedure,
        'public.is_support_admin()'::regprocedure,
        'public.my_owned_site_ids()'::regprocedure,
        -- Write-RPC gate, explicitly granted to authenticated (#80/#81).
        'public._campy_write_caller_allowed()'::regprocedure,
        -- Client RPCs. Each checks auth.uid() or the caller role inside.
        'public.apply_bulk_site_availability_blocks(uuid,jsonb)'::regprocedure,
        'public.apply_bulk_site_pricing_rules(uuid,jsonb)'::regprocedure,
        'public.campground_currency_lock_reason(uuid)'::regprocedure,
        'public.campground_has_shared_turnover_day(uuid)'::regprocedure,
        'public.campground_occupancy_by_site(uuid,date,date)'::regprocedure,
        'public.campground_reviews_moderation_caps(uuid[])'::regprocedure,
        'public.cancel_my_confirmed_booking(uuid)'::regprocedure,
        'public.cancel_pending_booking_hold(uuid)'::regprocedure,
        'public.claim_guest_assistant_message(integer)'::regprocedure,
        'public.claim_park_ops_assistant_message(uuid,integer)'::regprocedure,
        'public.confirm_pay_at_park_booking(uuid)'::regprocedure,
        'public.confirm_seasonal_renewal(uuid)'::regprocedure,
        'public.count_unread_campground_message_threads(uuid)'::regprocedure,
        'public.count_unread_my_message_threads()'::regprocedure,
        'public.count_unread_notifications()'::regprocedure,
        'public.create_booking(uuid,date,date,uuid,integer,integer,smallint[],integer,text)'::regprocedure,
        'public.create_seasonal_booking(uuid,uuid,integer,integer,smallint[],integer,text)'::regprocedure,
        'public.dismiss_campground_review_flags(uuid)'::regprocedure,
        'public.flag_campground_review(uuid,text)'::regprocedure,
        'public.get_campground_booking_terms(uuid)'::regprocedure,
        'public.get_campgrounds_admin(uuid)'::regprocedure,
        'public.get_message_thread(uuid)'::regprocedure,
        'public.is_campground_park_owner(uuid)'::regprocedure,
        'public.list_booking_site_move_candidates(uuid)'::regprocedure,
        'public.list_campground_bookings_for_ops(uuid)'::regprocedure,
        'public.list_campground_booking_site_moves(uuid)'::regprocedure,
        'public.list_campground_message_threads(uuid,timestamp with time zone,uuid,integer)'::regprocedure,
        'public.list_guest_campground_seasonal(uuid)'::regprocedure,
        'public.list_message_thread_messages(uuid,timestamp with time zone,uuid,timestamp with time zone,uuid,integer)'::regprocedure,
        'public.list_my_booking_parks()'::regprocedure,
        'public.list_my_message_threads(timestamp with time zone,uuid,integer)'::regprocedure,
        'public.list_my_notification_settings()'::regprocedure,
        'public.list_open_flagged_campground_reviews(integer)'::regprocedure,
        'public.list_seasonal_roster(uuid)'::regprocedure,
        'public.mark_all_notifications_read()'::regprocedure,
        'public.mark_message_thread_read(uuid,timestamp with time zone)'::regprocedure,
        'public.mark_notification_read(uuid)'::regprocedure,
        'public.mark_pay_at_park_booking(uuid,text)'::regprocedure,
        'public.move_booking_site(uuid,uuid,boolean,text)'::regprocedure,
        'public.my_campground_reviews(uuid)'::regprocedure,
        'public.my_flagged_review_ids(uuid)'::regprocedure,
        'public.my_reviewed_booking_ids(uuid)'::regprocedure,
        'public.park_cancel_confirmed_booking(uuid,text)'::regprocedure,
        'public.post_message(uuid,text)'::regprocedure,
        'public.preview_bulk_site_availability_blocks(uuid,jsonb)'::regprocedure,
        'public.preview_bulk_site_pricing_rules(uuid,jsonb)'::regprocedure,
        'public.quote_nightly_site(uuid,date,date,integer,integer,smallint[],integer)'::regprocedure,
        'public.record_guest_assistant_usage(uuid,text,integer,integer,integer,bigint)'::regprocedure,
        'public.record_park_ops_assistant_usage(uuid,text,integer,integer,integer,bigint)'::regprocedure,
        'public.release_seasonal_renewal(uuid)'::regprocedure,
        'public.rollover_seasonal_renewals(uuid,uuid)'::regprocedure,
        'public.save_my_notification_preference(text,boolean,boolean)'::regprocedure,
        'public.search_seasonal_campgrounds_near(double precision,double precision,double precision,text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,integer,integer,smallint[],integer,text)'::regprocedure,
        'public.search_seasonal_campgrounds(text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,integer,integer,smallint[],integer,text,double precision,double precision,double precision)'::regprocedure,
        'public.seasonal_site_is_available(uuid,uuid)'::regprocedure,
        'public.set_campground_age_bands(uuid,jsonb)'::regprocedure,
        'public.set_campground_review_hidden(uuid,boolean,text)'::regprocedure,
        'public.set_campground_review_owner_reply(uuid,text)'::regprocedure,
        'public.set_user_role(uuid,text)'::regprocedure,
        'public.start_message_thread(uuid,uuid,text)'::regprocedure
      ]::oid[])
  ) AS leaked;
  IF v_unlocked IS NOT NULL THEN
    RAISE EXCEPTION 'public SECURITY DEFINER functions executable by anon or authenticated outside the allowlist: %',
      v_unlocked;
  END IF;
  RAISE NOTICE 'ok client-executable SECURITY DEFINER functions match the allowlist';

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', v_guest_jwt, true);
  SELECT c.id INTO v_booking
  FROM public.create_booking(
    v_site_cancel,
    (timezone('America/Vancouver', now()))::date + 21,
    (timezone('America/Vancouver', now()))::date + 23,
    NULL,
    2
  ) AS c;
  EXECUTE 'RESET ROLE';
  UPDATE public.bookings
  SET status_id = v_confirmed_id, hold_expires_at = NULL, updated_at = clock_timestamp()
  WHERE id = v_booking;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', v_guest_jwt, true);
  PERFORM * FROM public.cancel_my_confirmed_booking(v_booking);
  EXECUTE 'RESET ROLE';
  SELECT bs.name INTO v_role
  FROM public.bookings AS b
  JOIN public.booking_statuses AS bs ON bs.id = b.status_id
  WHERE b.id = v_booking;
  IF v_role IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION 'guest cancel after helper revoke want cancelled, got %', v_role;
  END IF;
  PERFORM set_config('request.jwt.claims', '', true);
  RAISE NOTICE 'ok guest cancel still works after helper revoke';
END;
$smoke$;

ROLLBACK;

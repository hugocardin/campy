-- Security advisor smoke (#198, #249, #250, #251).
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
-- seasonal_window_is_free while service_role still can, and that anon
-- cannot EXECUTE confirm_seasonal_renewal, release_seasonal_renewal,
-- rollover_seasonal_renewals, or list_seasonal_roster while authenticated
-- and service_role still can. A catalog check fails if any public
-- function, including SECURITY INVOKER helpers and trigger functions and
-- excluding extension members, is executable by anon outside the guest
-- allowlist, or if any public SECURITY DEFINER function, excluding trigger
-- returns and extension members, is executable by authenticated outside the
-- signed-in allowlist. The four park-ops RPCs stay on the signed-in list
-- because authenticated park operators still call them. Rolled-back checks
-- also cover default privileges: a new public function created by the
-- migration role gets no anon or authenticated EXECUTE, a new public table
-- and sequence give anon no privileges while authenticated and service_role
-- keep their defaults, DROP + CREATE of a guest RPC drops anon EXECUTE
-- until it is granted again, CREATE OR REPLACE keeps grants, and new
-- private / search_private functions stay owner-executable and receive no
-- PUBLIC EXECUTE. Existing table, view, sequence, and function grants stay.
-- Listed guest-readable relations and the column grants guest reads
-- need stay anon-readable, and guest reads as anon still work.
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
  v_support_admin uuid := 'a1980001-0000-4000-8000-000000000004';
  v_park uuid := 'a1980001-0000-4000-8000-000000000010';
  v_site uuid := 'a1980001-0000-4000-8000-000000000021';
  v_site_cancel uuid := 'a1980001-0000-4000-8000-000000000022';
  v_season uuid := 'a1980001-0000-4000-8000-000000000031';
  v_hold uuid;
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
  v_support_admin_role_id integer;
  v_site_type_id integer;
  v_pending_id integer;
  v_confirmed_id integer;
  v_renewal_id integer;
  v_season_start date;
  v_season_end date;
  v_available boolean;
  v_shared boolean;
  v_helper_sigs text[] := ARRAY[
    'public.campground_local_date(uuid)',
    'public.campy_plan_commission(text,text,numeric)',
    'public.campy_booking_payment_amounts(text,text,numeric,text)',
    'public.seasonal_renewal_hold_is_live(uuid)',
    'public.seasonal_window_is_free(uuid,date,date)'
  ];
  v_helper_names text[] := ARRAY[
    'campground_local_date',
    'campy_plan_commission',
    'campy_booking_payment_amounts',
    'seasonal_renewal_hold_is_live',
    'seasonal_window_is_free'
  ];
  v_helper_calls text[];
  v_fn_def text;
  v_owner_exec boolean;
  v_park_ops_sigs text[] := ARRAY[
    'public.confirm_seasonal_renewal(uuid)',
    'public.release_seasonal_renewal(uuid)',
    'public.rollover_seasonal_renewals(uuid,uuid)',
    'public.list_seasonal_roster(uuid)'
  ];
  v_park_ops_names text[] := ARRAY[
    'confirm_seasonal_renewal',
    'release_seasonal_renewal',
    'rollover_seasonal_renewals',
    'list_seasonal_roster'
  ];
  v_park_ops_calls text[];
  v_roster_count bigint;
  v_i integer;
  v_client_role text;
  v_guest_allowlist text[] := ARRAY[
    -- Guest RPCs, SECURITY DEFINER
    'public.get_campground_booking_terms(uuid)',
    'public.list_guest_campground_seasonal(uuid)',
    'public.quote_nightly_site(uuid,date,date,integer,integer,smallint[],integer)',
    'public.search_seasonal_campgrounds(text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,integer,integer,smallint[],integer,text,double precision,double precision,double precision)',
    'public.search_seasonal_campgrounds_near(double precision,double precision,double precision,text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,integer,integer,smallint[],integer,text)',
    'public.seasonal_site_is_available(uuid,uuid)',
    -- Guest RPCs, SECURITY INVOKER
    'public.search_campgrounds(text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,date,date,integer,integer,smallint[],integer,text)',
    'public.search_campgrounds_near(double precision,double precision,double precision,text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,date,date,integer,integer,smallint[],integer,text)',
    'public.suggest_campgrounds(text,integer)',
    'public.list_public_campground_reviews(uuid,integer,timestamp with time zone,uuid)',
    'public.list_campground_province_raws()',
    -- INVOKER helpers guest RPCs call
    'public.campground_search_prepare()',
    'public.campground_matching_site_min_price(uuid,smallint[],text[],text,numeric,text,text[],numeric,date,date,integer,integer,smallint[],integer)',
    'public.campground_age_bands_snapshot(uuid)',
    'public.campground_is_pet_friendly(uuid)',
    'public.convert_currency_amount(numeric,text,text)',
    'public.currency_exchange_rate(text,text)',
    'public.seed_currency_exchange_rate(text,text)',
    'public.immutable_unaccent(text)',
    'public.fold_listing_key(text)',
    'public.normalize_campground_site_filter_params(smallint[],boolean,boolean,text,numeric,text,text[],numeric,date,date,integer)',
    'public.normalize_guest_amenity_ids(text[])',
    'public.normalize_listing_country(text)',
    'public.normalize_listing_currency(text)',
    'public.normalize_pet_count(integer)',
    'public.normalize_stay_party(integer,integer,smallint[])',
    'public.booking_child_ages_ok(smallint[])',
    'public.booking_max_nights()',
    'public.guest_count_min()',
    'public.guest_count_max()',
    'public.electricity_amp_values()',
    'public.stay_party_capacity_count(integer,integer,smallint[],jsonb)',
    'public.age_band_for_child(jsonb,integer)',
    'public.site_effective_nightly_price(numeric,jsonb,date,date,integer,integer,smallint[],jsonb,integer,numeric,text)',
    'public.site_stay_total_price(numeric,jsonb,date,date,integer,integer,smallint[],jsonb,integer,numeric,text)',
    'public.site_price_for_night(numeric,jsonb,date,integer,integer,smallint[],jsonb,integer,numeric,text)',
    'public.site_party_nightly_surcharge(jsonb,integer,integer,smallint[],jsonb)',
    'public.site_per_person_surcharge(jsonb,integer)',
    -- Index / CHECK helpers on tables anon can read
    'public.amenity_code_canonical_key(text)',
    'public.electricity_amps_valid(smallint[])'
  ];
  -- Guest-readable relations that currently have table-level anon SELECT.
  -- Extension relations such as spatial_ref_sys stay out of this list.
  -- campgrounds and campground_reviews use column grants below.
  v_guest_readable_relations text[] := ARRAY[
    'public.amenities',
    'public.amenity_categories',
    'public.booking_statuses',
    'public.campground_age_bands',
    'public.campground_amenities',
    'public.currency_exchange_rates',
    'public.deposit_refund_rules',
    'public.site_amenities',
    'public.site_types',
    'public.sites',
    'public.v_campground_review_stats',
    'public.v_campgrounds'
  ];
  -- Columns guest reads need. Each entry is relation.column so a shifted
  -- name cannot check the wrong table. campgrounds.owner_id, created_at,
  -- and updated_at stay granted but are not guest reads.
  -- phone is on the guest campground select and search results.
  -- hidden_at and booking_confirmed are read by the public review list,
  -- review stats, and search rating filter.
  v_guest_column_grants text[] := ARRAY[
    'public.campgrounds.active',
    'public.campgrounds.address',
    'public.campgrounds.city',
    'public.campgrounds.country',
    'public.campgrounds.cover_photo',
    'public.campgrounds.currency',
    'public.campgrounds.description',
    'public.campgrounds.id',
    'public.campgrounds.location',
    'public.campgrounds.name',
    'public.campgrounds.payment_mode',
    'public.campgrounds.pet_fee_amount',
    'public.campgrounds.pet_fee_mode',
    'public.campgrounds.phone',
    'public.campgrounds.photos',
    'public.campgrounds.plan_code',
    'public.campgrounds.postal_code',
    'public.campgrounds.province',
    'public.campgrounds.website',
    'public.campground_reviews.author_display_name',
    'public.campground_reviews.body',
    'public.campground_reviews.booking_confirmed',
    'public.campground_reviews.campground_id',
    'public.campground_reviews.created_at',
    'public.campground_reviews.edited_at',
    'public.campground_reviews.hidden_at',
    'public.campground_reviews.id',
    'public.campground_reviews.owner_replied_at',
    'public.campground_reviews.owner_reply',
    'public.campground_reviews.rating',
    'public.campground_reviews.updated_at'
  ];

  owner_jwt text;
  admin_jwt text;
  support_admin_jwt text;
  anon_jwt text := json_build_object('role', 'anon')::text;

  v_cfg text[];
  v_role text;
  v_n bigint;
  v_reply text;
  v_desc text;
  v_active boolean;
  v_name text;
  v_trigger_sigs text[] := ARRAY[
    'public._campy_message_after_insert()',
    'public.audit_notification_event_type_change()',
    'public.bookings_refuse_same_day_turnover()',
    'public.bookings_seasonal_guard()',
    'public.campground_age_bands_enforce_coverage()',
    'public.campground_review_flags_before_insert()',
    'public.campground_season_site_rates_guard()',
    'public.campground_seasons_guard_booked_dates()',
    'public.campgrounds_normalize_listing_location()',
    'public.guard_notification_read_at()',
    'public.protect_campground_currency_change()',
    'public.protect_hookup_amenity_codes()',
    'public.protect_seeded_site_type_codes()',
    'public.restrict_campground_updates()',
    'public.site_types_enforce_sites_compatible()',
    'public.sites_enforce_type_attributes()',
    'public.sites_lock_campground_for_currency()'
  ];
  v_policy_qual text;
  v_unlocked text;
  v_review_flag uuid;
  v_site_rate uuid;
  v_max_rig numeric;
  err_state text;
  err_msg text;
  err_constraint text;
BEGIN
  SELECT ur.id INTO v_owner_role_id FROM public.user_roles AS ur WHERE ur.code = 'owner';
  SELECT ur.id INTO v_admin_role_id FROM public.user_roles AS ur WHERE ur.code = 'platform_admin';
  SELECT ur.id INTO v_support_admin_role_id FROM public.user_roles AS ur WHERE ur.code = 'admin';
  SELECT ur.id INTO v_user_role_id FROM public.user_roles AS ur WHERE ur.code = 'user';
  SELECT st.id INTO v_site_type_id FROM public.site_types AS st WHERE st.code = 'RV' LIMIT 1;
  SELECT bs.id INTO v_pending_id FROM public.booking_statuses AS bs WHERE bs.name = 'pending';
  SELECT bs.id INTO v_confirmed_id FROM public.booking_statuses AS bs WHERE bs.name = 'confirmed';
  SELECT bs.id INTO v_renewal_id FROM public.booking_statuses AS bs WHERE bs.name = 'renewal_hold';

  IF v_owner_role_id IS NULL OR v_admin_role_id IS NULL
     OR v_support_admin_role_id IS NULL OR v_user_role_id IS NULL THEN
    RAISE EXCEPTION 'user_roles missing owner/admin/platform_admin/user';
  END IF;
  IF v_site_type_id IS NULL THEN
    RAISE EXCEPTION 'site_types missing RV';
  END IF;
  IF v_pending_id IS NULL OR v_confirmed_id IS NULL OR v_renewal_id IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing pending/confirmed/renewal_hold';
  END IF;

  -- Keep the seeded season ahead of seasonal_site_is_available's start-date floor.
  v_season_start := (date_trunc('year', current_date) + interval '2 years')::date;
  v_season_end := v_season_start + 9;

  v_helper_calls := ARRAY[
    format('SELECT public.campground_local_date(%L::uuid)', v_park),
    'SELECT public.campy_plan_commission(''starter'', ''CAD'', 100)',
    'SELECT * FROM public.campy_booking_payment_amounts(''starter'', ''CAD'', 100, ''pay_at_park'')',
    format('SELECT public.seasonal_renewal_hold_is_live(%L::uuid)', v_site),
    format(
      'SELECT public.seasonal_window_is_free(%L::uuid, %L::date, %L::date)',
      v_site, v_season_start, v_season_end + 1
    )
  ];

  EXECUTE 'RESET ROLE';
  EXECUTE 'RESET SESSION AUTHORIZATION';
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO auth.users (id, email) VALUES
    (v_owner, 'security-advisor-smoke-owner@example.com'),
    (v_admin, 'security-advisor-smoke-admin@example.com'),
    (v_support_admin, 'security-advisor-smoke-support@example.com'),
    (v_guest, 'security-advisor-smoke-guest@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_owner, v_owner_role_id, 'Security Advisor Smoke Owner', 'security-advisor-smoke-owner@example.com'),
    (v_admin, v_admin_role_id, 'Security Advisor Smoke Admin', 'security-advisor-smoke-admin@example.com'),
    (v_support_admin, v_support_admin_role_id, 'Security Advisor Smoke Support', 'security-advisor-smoke-support@example.com'),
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
  support_admin_jwt := json_build_object('sub', v_support_admin::text, 'role', 'authenticated')::text;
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

  SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text)
  INTO v_unlocked
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname IN (
      '_campy_booking_status_id',
      '_campy_normalize_owner_reply'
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

  PERFORM * FROM public.get_campground_booking_terms(v_park);
  PERFORM * FROM public.list_public_campground_reviews(v_park);
  PERFORM * FROM public.list_campground_province_raws();
  IF public.quote_nightly_site(
       v_site,
       (timezone('America/Vancouver', now()))::date + 21,
       (timezone('America/Vancouver', now()))::date + 23,
       2
     ) IS NULL THEN
    RAISE EXCEPTION 'anon quote_nightly_site must still price the smoke site';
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

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', admin_jwt, true);
  SELECT count(*) INTO v_n FROM public.commission_types;
  IF v_n < 1 THEN
    RAISE EXCEPTION 'platform_admin must still read commission_types via current_user_role_code RLS';
  END IF;

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', support_admin_jwt, true);
  v_role := public.current_user_role_code();
  IF v_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'support admin current_user_role_code want admin, got %', v_role;
  END IF;
  SELECT count(*) INTO v_n FROM public.commission_types;
  IF v_n < 1 THEN
    RAISE EXCEPTION 'admin must still read commission_types via current_user_role_code RLS';
  END IF;

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', v_guest_jwt, true);
  SELECT count(*) INTO v_n FROM public.commission_types;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'signed-in guest must not read commission_types, got %', v_n;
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
  FOR v_i IN 1..array_length(v_helper_sigs, 1) LOOP
    IF has_function_privilege('anon', v_helper_sigs[v_i], 'execute')
       OR has_function_privilege('authenticated', v_helper_sigs[v_i], 'execute') THEN
      RAISE EXCEPTION 'anon and authenticated must not EXECUTE %', v_helper_names[v_i];
    END IF;
    IF NOT has_function_privilege('service_role', v_helper_sigs[v_i], 'execute') THEN
      RAISE EXCEPTION 'service_role must keep EXECUTE on %', v_helper_names[v_i];
    END IF;
  END LOOP;

  FOREACH v_client_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    EXECUTE 'RESET ROLE';
    EXECUTE format('SET LOCAL ROLE %I', v_client_role);
    IF v_client_role = 'anon' THEN
      PERFORM set_config('request.jwt.claims', anon_jwt, true);
    ELSE
      PERFORM set_config('request.jwt.claims', v_guest_jwt, true);
    END IF;

    FOR v_i IN 1..array_length(v_helper_calls, 1) LOOP
      BEGIN
        EXECUTE v_helper_calls[v_i];
        RAISE EXCEPTION '% % must be denied', v_client_role, v_helper_names[v_i];
      EXCEPTION
        WHEN insufficient_privilege THEN
          GET STACKED DIAGNOSTICS err_msg = MESSAGE_TEXT;
          IF err_msg NOT LIKE 'permission denied for function ' || v_helper_names[v_i] || '%' THEN
            RAISE EXCEPTION '% % want permission denied for function %, got %',
              v_client_role, v_helper_names[v_i], v_helper_names[v_i], err_msg;
          END IF;
        WHEN OTHERS THEN
          GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
          IF err_msg LIKE v_client_role || ' ' || v_helper_names[v_i] || ' must be denied%' THEN
            RAISE;
          END IF;
          RAISE EXCEPTION '% % want permission denied for function %, got % / %',
            v_client_role, v_helper_names[v_i], v_helper_names[v_i], err_state, err_msg;
      END;
    END LOOP;
  END LOOP;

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

  -- Seasonal site, future season, and rate so the window helper and
  -- seasonal_site_is_available evaluate a real free window.
  UPDATE public.sites
  SET stay_mode = 'both'
  WHERE id = v_site;
  INSERT INTO public.campground_seasons (
    id, campground_id, name, start_date, end_date, renewal_deadline, active
  ) VALUES (
    v_season, v_park, 'Advisor Smoke Season', v_season_start, v_season_end, NULL, true
  );
  INSERT INTO public.campground_season_site_type_rates (season_id, site_type_id, amount)
  VALUES (v_season, v_site_type_id, 1200);

  EXECUTE 'SET LOCAL ROLE service_role';
  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('role', 'service_role')::text,
    true
  );
  SELECT public.seasonal_window_is_free(v_site, v_season_start, v_season_end + 1)
    INTO v_window_free;
  IF v_window_free IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'service_role seasonal_window_is_free want true on a free season window, got %',
      v_window_free;
  END IF;
  SELECT public.seasonal_renewal_hold_is_live(v_site) INTO v_hold_live;
  IF v_hold_live IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'service_role seasonal_renewal_hold_is_live want false for a site id, got %',
      v_hold_live;
  END IF;

  EXECUTE 'RESET ROLE';
  SELECT public.seasonal_window_is_free(v_site, v_season_start, v_season_end + 1)
    INTO v_window_free;
  IF v_window_free IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'owner seasonal_window_is_free want true on a free season window, got %',
      v_window_free;
  END IF;
  RAISE NOTICE 'ok DEFINER-only helpers deny anon/authenticated and allow service_role';

  -- Free seasonal site: anon availability must reach seasonal_window_is_free.
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);
  SELECT public.seasonal_site_is_available(v_season, v_site) INTO v_available;
  IF v_available IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'anon seasonal_site_is_available want true on a free rated season, got %',
      v_available;
  END IF;
  PERFORM * FROM public.list_guest_campground_seasonal(v_park);
  SELECT count(*) INTO v_n
  FROM public.search_seasonal_campgrounds() AS s
  WHERE s.id = v_park;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'anon search_seasonal_campgrounds must still find the smoke park, got %',
      v_n;
  END IF;
  SELECT count(*) INTO v_n
  FROM public.search_seasonal_campgrounds_near(49.70, -123.15, 50000) AS s
  WHERE s.id = v_park;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'anon search_seasonal_campgrounds_near must still find the smoke park, got %',
      v_n;
  END IF;

  EXECUTE 'RESET ROLE';
  INSERT INTO public.bookings (
    user_id, site_id, check_in, check_out, total_price, status_id,
    stay_type, season_id, guest_count
  ) VALUES (
    v_guest, v_site, v_season_start, v_season_end + 1, 1200, v_renewal_id,
    'seasonal', v_season, 2
  )
  RETURNING id INTO v_hold;

  SELECT public.seasonal_renewal_hold_is_live(v_hold) INTO v_hold_live;
  IF v_hold_live IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'owner seasonal_renewal_hold_is_live want true for a live hold, got %',
      v_hold_live;
  END IF;
  SELECT public.seasonal_window_is_free(v_site, v_season_start, v_season_end + 1)
    INTO v_window_free;
  IF v_window_free IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'seasonal_window_is_free want false while a live hold covers the season, got %',
      v_window_free;
  END IF;
  SELECT public.seasonal_window_is_free(v_site, v_season_end + 3, v_season_end + 5)
    INTO v_window_free;
  IF v_window_free IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'seasonal_window_is_free want true on a window after the hold, got %',
      v_window_free;
  END IF;

  -- Back-to-back nightly stay shares the hold checkout day. Default
  -- same_day_turnover allows the insert; the park-ops note still reports it.
  INSERT INTO public.bookings (
    user_id, site_id, check_in, check_out, total_price, status_id, guest_count
  ) VALUES (
    v_guest, v_site, v_season_end + 1, v_season_end + 3, 80, v_confirmed_id, 2
  );

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  SELECT public.campground_has_shared_turnover_day(v_park) INTO v_shared;
  IF v_shared IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'owner campground_has_shared_turnover_day want true for a live hold and the next arrival, got %',
      v_shared;
  END IF;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  RAISE NOTICE 'ok DEFINER callers still run after helper revoke';

  -- -------------------------------------------------------------------------
  -- Park-ops seasonal RPCs: anon cannot EXECUTE; authenticated and
  -- service_role keep EXECUTE. Each already rejects non-managers through
  -- can_manage_campground. They stay on the client-callable allowlist
  -- because signed-in park operators still call them.
  -- -------------------------------------------------------------------------
  v_park_ops_calls := ARRAY[
    format(
      'SELECT public.confirm_seasonal_renewal(%L::uuid)',
      '00000000-0000-4000-8000-000000000000'
    ),
    format(
      'SELECT public.release_seasonal_renewal(%L::uuid)',
      '00000000-0000-4000-8000-000000000000'
    ),
    format(
      'SELECT * FROM public.rollover_seasonal_renewals(%L::uuid, %L::uuid)',
      v_park, '00000000-0000-4000-8000-000000000000'
    ),
    format('SELECT * FROM public.list_seasonal_roster(%L::uuid)', v_season)
  ];

  FOR v_i IN 1..array_length(v_park_ops_sigs, 1) LOOP
    IF has_function_privilege('anon', v_park_ops_sigs[v_i], 'execute') THEN
      RAISE EXCEPTION 'anon must not EXECUTE %', v_park_ops_names[v_i];
    END IF;
    IF NOT has_function_privilege(
         'authenticated', v_park_ops_sigs[v_i], 'execute'
       ) THEN
      RAISE EXCEPTION 'authenticated must keep EXECUTE on %', v_park_ops_names[v_i];
    END IF;
    IF NOT has_function_privilege(
         'service_role', v_park_ops_sigs[v_i], 'execute'
       ) THEN
      RAISE EXCEPTION 'service_role must keep EXECUTE on %', v_park_ops_names[v_i];
    END IF;
  END LOOP;

  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);
  FOR v_i IN 1..array_length(v_park_ops_calls, 1) LOOP
    BEGIN
      EXECUTE v_park_ops_calls[v_i];
      RAISE EXCEPTION 'anon % must be denied', v_park_ops_names[v_i];
    EXCEPTION
      WHEN insufficient_privilege THEN
        GET STACKED DIAGNOSTICS err_msg = MESSAGE_TEXT;
        -- can_manage_campground also raises 42501 ('park_ops required').
        -- Anon must fail on the grant, before the RPC body runs.
        IF err_msg NOT LIKE 'permission denied for function '
             || v_park_ops_names[v_i] || '%' THEN
          RAISE EXCEPTION 'anon % want permission denied for function %, got %',
            v_park_ops_names[v_i], v_park_ops_names[v_i], err_msg;
        END IF;
      WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
        IF err_msg LIKE 'anon ' || v_park_ops_names[v_i] || ' must be denied%' THEN
          RAISE;
        END IF;
        RAISE EXCEPTION 'anon % want permission denied for function %, got % / %',
          v_park_ops_names[v_i], v_park_ops_names[v_i], err_state, err_msg;
    END;
  END LOOP;

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  SELECT count(*) INTO v_roster_count
  FROM public.list_seasonal_roster(v_season) AS r
  WHERE r.booking_id = v_hold;
  IF v_roster_count IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'owner list_seasonal_roster want the live hold, got %',
      v_roster_count;
  END IF;
  BEGIN
    PERFORM public.confirm_seasonal_renewal(
      '00000000-0000-4000-8000-000000000000'::uuid
    );
    RAISE EXCEPTION 'owner confirm_seasonal_renewal dummy id must fail inside the RPC';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'owner confirm_seasonal_renewal dummy id must fail inside the RPC%' THEN
        RAISE;
      END IF;
      IF err_msg LIKE 'permission denied for function confirm_seasonal_renewal%' THEN
        RAISE EXCEPTION 'authenticated must keep EXECUTE on confirm_seasonal_renewal';
      END IF;
      IF err_state IS DISTINCT FROM 'P0002' THEN
        RAISE EXCEPTION 'owner confirm_seasonal_renewal dummy want P0002, got % / %',
          err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM public.release_seasonal_renewal(
      '00000000-0000-4000-8000-000000000000'::uuid
    );
    RAISE EXCEPTION 'owner release_seasonal_renewal dummy id must fail inside the RPC';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'owner release_seasonal_renewal dummy id must fail inside the RPC%' THEN
        RAISE;
      END IF;
      IF err_msg LIKE 'permission denied for function release_seasonal_renewal%' THEN
        RAISE EXCEPTION 'authenticated must keep EXECUTE on release_seasonal_renewal';
      END IF;
      IF err_state IS DISTINCT FROM 'P0002' THEN
        RAISE EXCEPTION 'owner release_seasonal_renewal dummy want P0002, got % / %',
          err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM * FROM public.rollover_seasonal_renewals(
      v_park, '00000000-0000-4000-8000-000000000000'::uuid
    );
    RAISE EXCEPTION 'owner rollover_seasonal_renewals dummy id must fail inside the RPC';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_msg LIKE 'owner rollover_seasonal_renewals dummy id must fail inside the RPC%' THEN
        RAISE;
      END IF;
      IF err_msg LIKE 'permission denied for function rollover_seasonal_renewals%' THEN
        RAISE EXCEPTION 'authenticated must keep EXECUTE on rollover_seasonal_renewals';
      END IF;
      IF err_state IS DISTINCT FROM 'P0002' THEN
        RAISE EXCEPTION 'owner rollover_seasonal_renewals dummy want P0002, got % / %',
          err_state, err_msg;
      END IF;
  END;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  RAISE NOTICE 'ok park-ops seasonal RPCs deny anon and allow authenticated';

  -- -------------------------------------------------------------------------
  -- Catalog guard: public functions, including SECURITY INVOKER helpers and
  -- trigger functions, excluding extension members.
  --   * anon EXECUTE is allowed only for the guest allowlist (guest RPCs,
  --     INVOKER helpers those RPCs call, and index / CHECK helpers).
  --   * authenticated EXECUTE on SECURITY DEFINER functions is allowed for
  --     guest RPCs plus signed-in RPCs and RLS helpers.
  -- An authenticated-only RPC that becomes anon-executable fails the anon
  -- check, even if authenticated still needs it.
  -- Only add a signature after confirming guests need it, the function
  -- enforces its own auth, is required by an RLS policy, or is an
  -- intentional client RPC.
  -- -------------------------------------------------------------------------
  SELECT string_agg(wanted.signature, ', ' ORDER BY wanted.signature)
  INTO v_unlocked
  FROM unnest(v_guest_allowlist) AS wanted(signature)
  WHERE to_regprocedure(wanted.signature) IS NULL
     OR NOT has_function_privilege('anon', wanted.signature, 'execute');
  IF v_unlocked IS NOT NULL THEN
    RAISE EXCEPTION 'anon must EXECUTE every guest allowlist function, missing: %',
      v_unlocked;
  END IF;

  SELECT string_agg(leaked.signature, ', ' ORDER BY leaked.signature)
  INTO v_unlocked
  FROM (
    SELECT p.oid::regprocedure::text AS signature
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND NOT EXISTS (
        SELECT 1
        FROM pg_depend AS d
        WHERE d.objid = p.oid
          AND d.classid = 'pg_proc'::regclass
          AND d.deptype = 'e'
      )
      AND has_function_privilege('anon', p.oid, 'execute')
      AND p.oid <> ALL (
        SELECT to_regprocedure(wanted.signature)::oid
        FROM unnest(v_guest_allowlist) AS wanted(signature)
      )
  ) AS leaked;
  IF v_unlocked IS NOT NULL THEN
    RAISE EXCEPTION 'public functions executable by anon outside the guest allowlist: %',
      v_unlocked;
  END IF;

  IF has_function_privilege('anon', 'public.append_site_photo(uuid,uuid,text)', 'execute')
     OR has_function_privilege('anon', 'public.remove_site_photo(uuid,uuid,text)', 'execute') THEN
    RAISE EXCEPTION 'anon must not EXECUTE append_site_photo or remove_site_photo';
  END IF;
  IF NOT has_function_privilege(
       'authenticated', 'public.append_site_photo(uuid,uuid,text)', 'execute'
     )
     OR NOT has_function_privilege(
       'authenticated', 'public.remove_site_photo(uuid,uuid,text)', 'execute'
     ) THEN
    RAISE EXCEPTION 'authenticated must keep EXECUTE on append_site_photo and remove_site_photo';
  END IF;
  IF NOT has_function_privilege(
       'service_role', 'public.append_site_photo(uuid,uuid,text)', 'execute'
     )
     OR NOT has_function_privilege(
       'service_role', 'public.remove_site_photo(uuid,uuid,text)', 'execute'
     ) THEN
    RAISE EXCEPTION 'service_role must keep EXECUTE on append_site_photo and remove_site_photo';
  END IF;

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
      AND has_function_privilege('authenticated', p.oid, 'execute')
      AND p.oid <> ALL (ARRAY[
        -- Guest / public RPCs, also callable when signed in.
        'public.get_campground_booking_terms(uuid)'::regprocedure,
        'public.list_guest_campground_seasonal(uuid)'::regprocedure,
        'public.quote_nightly_site(uuid,date,date,integer,integer,smallint[],integer)'::regprocedure,
        'public.search_seasonal_campgrounds_near(double precision,double precision,double precision,text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,integer,integer,smallint[],integer,text)'::regprocedure,
        'public.search_seasonal_campgrounds(text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,integer,integer,smallint[],integer,text,double precision,double precision,double precision)'::regprocedure,
        'public.seasonal_site_is_available(uuid,uuid)'::regprocedure,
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
        -- Signed-in client RPCs. Each checks auth.uid() or the caller role.
        -- The four seasonal park-ops RPCs stay listed: authenticated keeps
        -- EXECUTE after the anon revoke.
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
        'public.get_campgrounds_admin(uuid)'::regprocedure,
        'public.get_message_thread(uuid)'::regprocedure,
        'public.is_campground_park_owner(uuid)'::regprocedure,
        'public.list_booking_site_move_candidates(uuid)'::regprocedure,
        'public.list_campground_bookings_for_ops(uuid)'::regprocedure,
        'public.list_campground_booking_site_moves(uuid)'::regprocedure,
        'public.list_campground_message_threads(uuid,timestamp with time zone,uuid,integer)'::regprocedure,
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
        'public.record_guest_assistant_usage(uuid,text,integer,integer,integer,bigint)'::regprocedure,
        'public.record_park_ops_assistant_usage(uuid,text,integer,integer,integer,bigint)'::regprocedure,
        'public.release_seasonal_renewal(uuid)'::regprocedure,
        'public.rollover_seasonal_renewals(uuid,uuid)'::regprocedure,
        'public.save_my_notification_preference(text,boolean,boolean)'::regprocedure,
        'public.set_campground_age_bands(uuid,jsonb)'::regprocedure,
        'public.set_campground_review_hidden(uuid,boolean,text)'::regprocedure,
        'public.set_campground_review_owner_reply(uuid,text)'::regprocedure,
        'public.set_user_role(uuid,text)'::regprocedure,
        'public.start_message_thread(uuid,uuid,text)'::regprocedure
      ]::oid[])
  ) AS leaked;
  IF v_unlocked IS NOT NULL THEN
    RAISE EXCEPTION 'public SECURITY DEFINER functions executable by authenticated outside the signed-in allowlist: %',
      v_unlocked;
  END IF;
  RAISE NOTICE 'ok client-executable SECURITY DEFINER functions match the allowlists';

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

  -- -------------------------------------------------------------------------
  -- Default privileges (#249, #251). These CREATE / DROP statements stay
  -- inside this transaction and roll back with the rest of the smoke.
  -- -------------------------------------------------------------------------
  EXECUTE 'RESET ROLE';
  EXECUTE 'RESET SESSION AUTHORIZATION';

  IF current_user IS DISTINCT FROM 'postgres' THEN
    RAISE EXCEPTION 'default-privilege smoke must run as the migration role postgres, got %',
      current_user;
  END IF;

  -- Existing grants stay after the default-privilege change. Guest reads
  -- as anon already ran earlier in this smoke. The relation list is the
  -- current guest-readable set, including sites and v_campgrounds.
  -- Column grants cover only the campgrounds and campground_reviews
  -- columns guest reads need. Those tables have no table-level anon SELECT.
  SELECT string_agg(wanted.rel, ', ' ORDER BY wanted.rel)
  INTO v_unlocked
  FROM unnest(v_guest_readable_relations) AS wanted(rel)
  WHERE to_regclass(wanted.rel) IS NULL
     OR NOT has_table_privilege('anon', wanted.rel, 'SELECT');
  IF v_unlocked IS NOT NULL THEN
    RAISE EXCEPTION 'anon must keep SELECT on guest-readable relations, missing: %',
      v_unlocked;
  END IF;
  SELECT string_agg(wanted.pair, ', ' ORDER BY wanted.pair)
  INTO v_unlocked
  FROM unnest(v_guest_column_grants) AS wanted(pair)
  CROSS JOIN LATERAL (
    SELECT
      split_part(wanted.pair, '.', 1) || '.' || split_part(wanted.pair, '.', 2) AS rel,
      split_part(wanted.pair, '.', 3) AS col
  ) AS parsed
  WHERE split_part(wanted.pair, '.', 4) <> ''
     OR to_regclass(parsed.rel) IS NULL
     OR CASE
          WHEN NOT EXISTS (
            SELECT 1
            FROM pg_attribute AS a
            WHERE a.attrelid = to_regclass(parsed.rel)
              AND a.attname = parsed.col
              AND a.attnum > 0
              AND NOT a.attisdropped
          ) THEN true
          ELSE NOT has_column_privilege('anon', parsed.rel, parsed.col, 'SELECT')
        END;
  IF v_unlocked IS NOT NULL THEN
    RAISE EXCEPTION 'anon must keep SELECT on guest column grants, missing: %',
      v_unlocked;
  END IF;
  IF NOT has_sequence_privilege(
       'authenticated', 'public.amenity_categories_id_seq', 'USAGE'
     )
     OR NOT has_sequence_privilege(
       'service_role', 'public.amenity_categories_id_seq', 'USAGE'
     ) THEN
    RAISE EXCEPTION 'authenticated and service_role must keep USAGE on existing public.amenity_categories_id_seq';
  END IF;
  IF NOT has_function_privilege(
       'authenticated', 'public.current_user_role_code()', 'execute'
     ) THEN
    RAISE EXCEPTION 'authenticated must keep EXECUTE on existing current_user_role_code';
  END IF;
  IF NOT has_function_privilege(
       'anon', 'public.list_campground_province_raws()', 'execute'
     ) THEN
    RAISE EXCEPTION 'anon must keep EXECUTE on existing list_campground_province_raws';
  END IF;
  RAISE NOTICE 'ok existing table, view, column, sequence, and function grants unchanged';

  CREATE TABLE public.campy_251_default_table (
    id integer
  );
  CREATE SEQUENCE public.campy_251_default_seq;

  IF has_table_privilege('anon', 'public.campy_251_default_table', 'SELECT')
     OR has_table_privilege('anon', 'public.campy_251_default_table', 'INSERT')
     OR has_table_privilege('anon', 'public.campy_251_default_table', 'UPDATE')
     OR has_table_privilege('anon', 'public.campy_251_default_table', 'DELETE')
     OR has_table_privilege('anon', 'public.campy_251_default_table', 'TRUNCATE')
     OR has_table_privilege('anon', 'public.campy_251_default_table', 'REFERENCES')
     OR has_table_privilege('anon', 'public.campy_251_default_table', 'TRIGGER') THEN
    RAISE EXCEPTION 'new public table must not grant anon any privilege by default';
  END IF;
  IF NOT has_table_privilege(
       'authenticated', 'public.campy_251_default_table', 'SELECT'
     )
     OR NOT has_table_privilege(
       'authenticated', 'public.campy_251_default_table', 'INSERT'
     )
     OR NOT has_table_privilege(
       'authenticated', 'public.campy_251_default_table', 'UPDATE'
     )
     OR NOT has_table_privilege(
       'authenticated', 'public.campy_251_default_table', 'DELETE'
     )
     OR NOT has_table_privilege(
       'authenticated', 'public.campy_251_default_table', 'TRUNCATE'
     )
     OR NOT has_table_privilege(
       'authenticated', 'public.campy_251_default_table', 'REFERENCES'
     )
     OR NOT has_table_privilege(
       'authenticated', 'public.campy_251_default_table', 'TRIGGER'
     ) THEN
    RAISE EXCEPTION 'new public table must still grant authenticated default privileges';
  END IF;
  IF NOT has_table_privilege(
       'service_role', 'public.campy_251_default_table', 'SELECT'
     )
     OR NOT has_table_privilege(
       'service_role', 'public.campy_251_default_table', 'INSERT'
     )
     OR NOT has_table_privilege(
       'service_role', 'public.campy_251_default_table', 'UPDATE'
     )
     OR NOT has_table_privilege(
       'service_role', 'public.campy_251_default_table', 'DELETE'
     )
     OR NOT has_table_privilege(
       'service_role', 'public.campy_251_default_table', 'TRUNCATE'
     )
     OR NOT has_table_privilege(
       'service_role', 'public.campy_251_default_table', 'REFERENCES'
     )
     OR NOT has_table_privilege(
       'service_role', 'public.campy_251_default_table', 'TRIGGER'
     ) THEN
    RAISE EXCEPTION 'new public table must still grant service_role default privileges';
  END IF;

  IF has_sequence_privilege('anon', 'public.campy_251_default_seq', 'USAGE')
     OR has_sequence_privilege('anon', 'public.campy_251_default_seq', 'SELECT')
     OR has_sequence_privilege('anon', 'public.campy_251_default_seq', 'UPDATE') THEN
    RAISE EXCEPTION 'new public sequence must not grant anon any privilege by default';
  END IF;
  IF NOT has_sequence_privilege(
       'authenticated', 'public.campy_251_default_seq', 'USAGE'
     )
     OR NOT has_sequence_privilege(
       'authenticated', 'public.campy_251_default_seq', 'SELECT'
     )
     OR NOT has_sequence_privilege(
       'authenticated', 'public.campy_251_default_seq', 'UPDATE'
     ) THEN
    RAISE EXCEPTION 'new public sequence must still grant authenticated default privileges';
  END IF;
  IF NOT has_sequence_privilege(
       'service_role', 'public.campy_251_default_seq', 'USAGE'
     )
     OR NOT has_sequence_privilege(
       'service_role', 'public.campy_251_default_seq', 'SELECT'
     )
     OR NOT has_sequence_privilege(
       'service_role', 'public.campy_251_default_seq', 'UPDATE'
     ) THEN
    RAISE EXCEPTION 'new public sequence must still grant service_role default privileges';
  END IF;
  DROP TABLE public.campy_251_default_table;
  DROP SEQUENCE public.campy_251_default_seq;
  RAISE NOTICE 'ok new public table and sequence deny anon and keep authenticated/service_role';

  CREATE FUNCTION public.campy_249_default_probe()
  RETURNS integer
  LANGUAGE sql
  AS $$ SELECT 1 $$;

  IF has_function_privilege('anon', 'public.campy_249_default_probe()', 'execute') THEN
    RAISE EXCEPTION 'new public function must not grant anon EXECUTE by default';
  END IF;
  IF has_function_privilege(
       'authenticated', 'public.campy_249_default_probe()', 'execute'
     ) THEN
    RAISE EXCEPTION 'new public function must not grant authenticated EXECUTE by default';
  END IF;
  IF NOT has_function_privilege(
       'service_role', 'public.campy_249_default_probe()', 'execute'
     ) THEN
    RAISE EXCEPTION 'new public function must still grant service_role EXECUTE by default';
  END IF;
  DROP FUNCTION public.campy_249_default_probe();
  RAISE NOTICE 'ok new public function denies anon and authenticated and keeps service_role';

  v_fn_def := pg_get_functiondef('public.list_campground_province_raws()'::regprocedure);
  EXECUTE v_fn_def;
  IF NOT has_function_privilege(
       'anon', 'public.list_campground_province_raws()', 'execute'
     ) THEN
    RAISE EXCEPTION 'CREATE OR REPLACE must keep anon EXECUTE on list_campground_province_raws';
  END IF;

  DROP FUNCTION public.list_campground_province_raws();
  EXECUTE v_fn_def;
  IF has_function_privilege(
       'anon', 'public.list_campground_province_raws()', 'execute'
     ) THEN
    RAISE EXCEPTION 'DROP + CREATE must leave list_campground_province_raws without anon EXECUTE';
  END IF;
  GRANT EXECUTE ON FUNCTION public.list_campground_province_raws() TO anon;
  IF NOT has_function_privilege(
       'anon', 'public.list_campground_province_raws()', 'execute'
     ) THEN
    RAISE EXCEPTION 'explicit GRANT must restore anon EXECUTE on list_campground_province_raws';
  END IF;
  RAISE NOTICE 'ok CREATE OR REPLACE keeps grants and DROP + CREATE needs anon re-grant';

  CREATE FUNCTION search_private.campy_249_owner_probe()
  RETURNS integer
  LANGUAGE sql
  AS $$ SELECT 1 $$;
  SELECT has_function_privilege(
           current_user, 'search_private.campy_249_owner_probe()', 'execute'
         )
    INTO v_owner_exec;
  IF v_owner_exec IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'new search_private function must stay executable by its owner';
  END IF;
  IF EXISTS (
       SELECT 1
       FROM pg_proc AS p
       CROSS JOIN LATERAL aclexplode(
         coalesce(p.proacl, acldefault('f', p.proowner))
       ) AS a
       WHERE p.oid = 'search_private.campy_249_owner_probe()'::regprocedure
         AND a.grantee = 0
     ) THEN
    RAISE EXCEPTION 'new search_private function must not grant PUBLIC EXECUTE';
  END IF;
  IF has_function_privilege(
       'anon', 'search_private.campy_249_owner_probe()', 'execute'
     ) THEN
    RAISE EXCEPTION 'new search_private function must not grant anon EXECUTE by default';
  END IF;
  DROP FUNCTION search_private.campy_249_owner_probe();

  CREATE FUNCTION private.campy_249_owner_probe()
  RETURNS integer
  LANGUAGE sql
  AS $$ SELECT 1 $$;
  SELECT has_function_privilege(
           current_user, 'private.campy_249_owner_probe()', 'execute'
         )
    INTO v_owner_exec;
  IF v_owner_exec IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'new private function must stay executable by its owner';
  END IF;
  IF EXISTS (
       SELECT 1
       FROM pg_proc AS p
       CROSS JOIN LATERAL aclexplode(
         coalesce(p.proacl, acldefault('f', p.proowner))
       ) AS a
       WHERE p.oid = 'private.campy_249_owner_probe()'::regprocedure
         AND a.grantee = 0
     ) THEN
    RAISE EXCEPTION 'new private function must not grant PUBLIC EXECUTE';
  END IF;
  IF has_function_privilege(
       'anon', 'private.campy_249_owner_probe()', 'execute'
     ) THEN
    RAISE EXCEPTION 'new private function must not grant anon EXECUTE by default';
  END IF;
  DROP FUNCTION private.campy_249_owner_probe();

  IF NOT has_function_privilege(
       'anon', 'search_private.site_stay_is_free(uuid,date,date)', 'execute'
     )
     OR NOT has_function_privilege(
       'authenticated', 'search_private.site_stay_is_free(uuid,date,date)', 'execute'
     ) THEN
    RAISE EXCEPTION 'search_private.site_stay_is_free must stay executable by anon and authenticated';
  END IF;
  RAISE NOTICE 'ok private/search_private owner execute and site_stay_is_free grants';

  -- -------------------------------------------------------------------------
  -- Pre-payment cleanup (#250).
  -- -------------------------------------------------------------------------
  EXECUTE 'RESET ROLE';
  EXECUTE 'RESET SESSION AUTHORIZATION';
  PERFORM set_config('request.jwt.claims', '', true);

  IF NOT EXISTS (SELECT 1 FROM public.bookings WHERE site_id = v_site) THEN
    RAISE EXCEPTION 'expected a booking on the smoke site before negative CHECK probes';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM unnest(v_guest_allowlist) AS wanted(signature)
    WHERE wanted.signature LIKE '%update_timestamp%'
       OR wanted.signature LIKE '%campground_has_matching_site%'
       OR wanted.signature LIKE '%is_valid_listing_postal%'
  ) THEN
    RAISE EXCEPTION 'guest allowlist must not name a dropped #250 function';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'update_timestamp',
        'campground_has_matching_site',
        'is_valid_listing_postal'
      )
  ) THEN
    RAISE EXCEPTION 'dropped #250 functions must no longer exist';
  END IF;

  IF to_regclass('public.bookings_site_idx') IS NOT NULL THEN
    RAISE EXCEPTION 'bookings_site_idx must be dropped';
  END IF;
  IF to_regclass('public.bookings_dates_idx') IS NULL THEN
    RAISE EXCEPTION 'bookings_dates_idx must remain';
  END IF;

  IF to_regclass('public.campground_season_site_rates_site_id_idx') IS NULL
     OR to_regclass('public.booking_site_moves_from_site_id_idx') IS NULL
     OR to_regclass('public.booking_site_moves_to_site_id_idx') IS NULL
     OR to_regclass('public.campground_amenities_amenity_id_idx') IS NULL
     OR to_regclass('public.site_amenities_amenity_id_idx') IS NULL
     OR to_regclass('public.user_notification_preferences_event_key_idx') IS NULL THEN
    RAISE EXCEPTION 'missing #250 foreign-key index';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'bookings_total_price_nonneg'
      AND conrelid = 'public.bookings'::regclass
      AND convalidated
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'bookings_commission_amount_nonneg'
      AND conrelid = 'public.bookings'::regclass
      AND convalidated
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'sites_price_per_night_base_nonneg'
      AND conrelid = 'public.sites'::regclass
      AND convalidated
  ) THEN
    RAISE EXCEPTION 'missing validated non-negative CHECK';
  END IF;

  BEGIN
    UPDATE public.bookings SET total_price = -1 WHERE site_id = v_site;
    RAISE EXCEPTION 'bookings.total_price must reject a negative value';
  EXCEPTION
    WHEN check_violation THEN
      GET STACKED DIAGNOSTICS err_constraint = CONSTRAINT_NAME;
      IF err_constraint IS DISTINCT FROM 'bookings_total_price_nonneg' THEN
        RAISE EXCEPTION 'bookings.total_price negative write want bookings_total_price_nonneg, got %',
          err_constraint;
      END IF;
  END;
  BEGIN
    UPDATE public.bookings SET commission_amount = -1 WHERE site_id = v_site;
    RAISE EXCEPTION 'bookings.commission_amount must reject a negative value';
  EXCEPTION
    WHEN check_violation THEN
      GET STACKED DIAGNOSTICS err_constraint = CONSTRAINT_NAME;
      IF err_constraint IS DISTINCT FROM 'bookings_commission_amount_nonneg' THEN
        RAISE EXCEPTION 'bookings.commission_amount negative write want bookings_commission_amount_nonneg, got %',
          err_constraint;
      END IF;
  END;
  BEGIN
    UPDATE public.sites SET price_per_night_base = -1 WHERE id = v_site;
    RAISE EXCEPTION 'sites.price_per_night_base must reject a negative value';
  EXCEPTION
    WHEN check_violation THEN
      GET STACKED DIAGNOSTICS err_constraint = CONSTRAINT_NAME;
      IF err_constraint IS DISTINCT FROM 'sites_price_per_night_base_nonneg' THEN
        RAISE EXCEPTION 'sites.price_per_night_base negative write want sites_price_per_night_base_nonneg, got %',
          err_constraint;
      END IF;
  END;

  SELECT pg_get_expr(pol.polqual, pol.polrelid) INTO v_policy_qual
  FROM pg_policy AS pol
  JOIN pg_class AS c ON c.oid = pol.polrelid
  JOIN pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'commission_types'
    AND pol.polname = 'Owners, admins and platform_admin can read commission_types';
  IF v_policy_qual IS NULL
     OR v_policy_qual NOT ILIKE '%SELECT%current_user_role_code%'
     OR v_policy_qual NOT ILIKE '%''owner''::text%'
     OR v_policy_qual NOT ILIKE '%''admin''::text%'
     OR v_policy_qual NOT ILIKE '%''platform_admin''::text%' THEN
    RAISE EXCEPTION 'commission_types SELECT policy must evaluate current_user_role_code through SELECT, got %',
      v_policy_qual;
  END IF;

  FOR v_i IN 1..array_length(v_trigger_sigs, 1) LOOP
    IF to_regprocedure(v_trigger_sigs[v_i]) IS NULL THEN
      RAISE EXCEPTION 'trigger function missing: %', v_trigger_sigs[v_i];
    END IF;
    IF has_function_privilege('anon', v_trigger_sigs[v_i], 'execute') THEN
      RAISE EXCEPTION 'anon must not EXECUTE %', v_trigger_sigs[v_i];
    END IF;
    IF has_function_privilege('authenticated', v_trigger_sigs[v_i], 'execute') THEN
      RAISE EXCEPTION 'authenticated must not EXECUTE %', v_trigger_sigs[v_i];
    END IF;
    IF NOT has_function_privilege('service_role', v_trigger_sigs[v_i], 'execute') THEN
      RAISE EXCEPTION 'service_role must keep EXECUTE on %', v_trigger_sigs[v_i];
    END IF;
  END LOOP;

  -- Authenticated writes that fire the revoked triggers. Direct table
  -- INSERT is not granted on bookings or campground_review_flags, so the
  -- guest path uses create_booking and flag_campground_review.
  EXECUTE 'RESET ROLE';
  EXECUTE 'RESET SESSION AUTHORIZATION';
  EXECUTE 'SET LOCAL SESSION AUTHORIZATION authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);

  UPDATE public.sites
  SET max_rig_length = 41,
      campground_id = v_park
  WHERE id = v_site;
  SELECT s.max_rig_length INTO v_max_rig FROM public.sites AS s WHERE s.id = v_site;
  IF v_max_rig IS DISTINCT FROM 41 THEN
    RAISE EXCEPTION 'owner site update after trigger revoke want max_rig_length 41, got %',
      v_max_rig;
  END IF;

  UPDATE public.campgrounds
  SET description = 'Advisor smoke owner edit after trigger revoke',
      postal_code = postal_code
  WHERE id = v_park;
  SELECT c.description INTO v_desc FROM public.campgrounds AS c WHERE c.id = v_park;
  IF v_desc IS DISTINCT FROM 'Advisor smoke owner edit after trigger revoke' THEN
    RAISE EXCEPTION 'owner campground update after trigger revoke failed, got %', v_desc;
  END IF;

  INSERT INTO public.campground_season_site_rates (season_id, site_id, amount)
  VALUES (v_season, v_site, 1300)
  RETURNING id INTO v_site_rate;
  IF v_site_rate IS NULL THEN
    RAISE EXCEPTION 'owner season site rate insert after trigger revoke returned no row';
  END IF;
  UPDATE public.campground_season_site_rates
  SET amount = 1310
  WHERE id = v_site_rate;
  SELECT r.amount INTO v_rate
  FROM public.campground_season_site_rates AS r
  WHERE r.id = v_site_rate;
  IF v_rate IS DISTINCT FROM 1310 THEN
    RAISE EXCEPTION 'owner season site rate update after trigger revoke want 1310, got %',
      v_rate;
  END IF;

  EXECUTE 'RESET SESSION AUTHORIZATION';
  EXECUTE 'SET LOCAL SESSION AUTHORIZATION authenticated';
  PERFORM set_config('request.jwt.claims', v_guest_jwt, true);
  SELECT c.id INTO v_booking
  FROM public.create_booking(
    v_site_cancel,
    (timezone('America/Vancouver', now()))::date + 40,
    (timezone('America/Vancouver', now()))::date + 42,
    NULL,
    2
  ) AS c;
  IF v_booking IS NULL THEN
    RAISE EXCEPTION 'guest create_booking after trigger revoke returned no row';
  END IF;

  SELECT public.flag_campground_review(
    '88888888-8888-4888-8888-888888888888',
    'Advisor smoke review flag after trigger revoke'
  ) INTO v_review_flag;
  IF v_review_flag IS NULL THEN
    RAISE EXCEPTION 'guest review flag after trigger revoke returned no row';
  END IF;

  EXECUTE 'RESET SESSION AUTHORIZATION';
  PERFORM set_config('request.jwt.claims', '', true);

  IF to_regclass('public.owners_stripe') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
       FROM pg_class AS c
       JOIN pg_namespace AS n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relname = 'owners_stripe'
         AND c.relrowsecurity
     ) THEN
    RAISE EXCEPTION 'owners_stripe must have RLS enabled when the table exists';
  END IF;
  RAISE NOTICE 'ok #250 cleanup: drops, indexes, checks, RLS, and trigger grants';
END;
$smoke$;

ROLLBACK;

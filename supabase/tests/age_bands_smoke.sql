-- Age-band SQL smoke (#167 slice 1).
--
-- Happy and bad paths for campground_age_bands / set_campground_age_bands,
-- party validation, capacity, included-slot pricing, and RLS.
-- Seeds park_ops rows inside one transaction, then ROLLBACKs.
--
-- Run via: npm run test:sql-smoke  (= sequential *_smoke.sql on the local fixture)
-- Do not run against the shared/live Supabase project.

BEGIN;

DO $smoke$
DECLARE
  v_owner uuid := 'a1670001-0000-4000-8000-000000000001';
  v_other_owner uuid := 'a1670001-0000-4000-8000-000000000002';
  v_guest uuid := 'a1670001-0000-4000-8000-000000000003';
  v_park uuid := 'a1670001-0000-4000-8000-000000000010';
  v_inactive uuid := 'a1670001-0000-4000-8000-000000000011';
  v_other_park uuid := 'a1670001-0000-4000-8000-000000000012';
  v_site uuid := 'a1670001-0000-4000-8000-000000000021';

  v_owner_role_id integer;
  v_user_role_id integer;
  v_site_type_id integer;

  owner_jwt text;
  other_jwt text;
  guest_jwt text;
  anon_jwt text := json_build_object('role', 'anon')::text;

  v_bands jsonb;
  v_ok boolean;
  v_reason text;
  v_n bigint;
  v_codes text;
  v_amount numeric;
  v_cap integer;
  v_match boolean;
  err_state text;
  err_msg text;
  err_detail text;

  v_valid_bands jsonb := jsonb_build_array(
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
    )
  );
BEGIN
  SELECT ur.id INTO v_owner_role_id FROM public.user_roles AS ur WHERE ur.code = 'owner';
  SELECT ur.id INTO v_user_role_id FROM public.user_roles AS ur WHERE ur.code = 'user';
  SELECT st.id INTO v_site_type_id FROM public.site_types AS st WHERE st.code = 'RV' LIMIT 1;

  IF v_owner_role_id IS NULL OR v_user_role_id IS NULL THEN
    RAISE EXCEPTION 'user_roles missing owner/user';
  END IF;
  IF v_site_type_id IS NULL THEN
    RAISE EXCEPTION 'site_types missing RV';
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO auth.users (id, email) VALUES
    (v_owner, 'age-bands-smoke-owner@example.com'),
    (v_other_owner, 'age-bands-smoke-other@example.com'),
    (v_guest, 'age-bands-smoke-guest@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_owner, v_owner_role_id, 'Age Bands Smoke Owner', 'age-bands-smoke-owner@example.com'),
    (v_other_owner, v_owner_role_id, 'Age Bands Smoke Other', 'age-bands-smoke-other@example.com'),
    (v_guest, v_user_role_id, 'Age Bands Smoke Guest', 'age-bands-smoke-guest@example.com')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        deleted_at = NULL;

  INSERT INTO public.campgrounds (
    id, owner_id, name, city, province, country, location, active,
    currency, commission_type_id, commission_value
  ) VALUES
    (
      v_park, v_owner, 'Age Bands Smoke Park', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.16, 49.71), 4326)::public.geography,
      true, 'CAD', 1, 0
    ),
    (
      v_inactive, v_owner, 'Age Bands Smoke Inactive', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.17, 49.72), 4326)::public.geography,
      false, 'CAD', 1, 0
    ),
    (
      v_other_park, v_other_owner, 'Age Bands Smoke Other Park', 'Banff', 'AB', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.11, 49.31), 4326)::public.geography,
      true, 'CAD', 1, 0
    )
  ON CONFLICT (id) DO UPDATE
    SET owner_id = EXCLUDED.owner_id,
        active = EXCLUDED.active;

  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length
  ) VALUES (
    v_site, v_park, 'AB-1', v_site_type_id, 40,
    '{"perPerson":{"amount":10,"included":2}}'::jsonb, 2, 'BACK_IN', 40
  )
  ON CONFLICT (id) DO UPDATE
    SET max_guests = EXCLUDED.max_guests,
        pricing_rules = EXCLUDED.pricing_rules;

  owner_jwt := json_build_object('sub', v_owner::text, 'role', 'authenticated')::text;
  other_jwt := json_build_object('sub', v_other_owner::text, 'role', 'authenticated')::text;
  guest_jwt := json_build_object('sub', v_guest::text, 'role', 'authenticated')::text;

  -- -------------------------------------------------------------------------
  -- Owner can replace bands; snapshot matches.
  -- -------------------------------------------------------------------------
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  IF NOT public.can_manage_campground(v_park) THEN
    RAISE EXCEPTION 'owner JWT failed can_manage_campground';
  END IF;

  SELECT count(*) INTO v_n
  FROM public.set_campground_age_bands(v_park, v_valid_bands);
  IF v_n IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'owner set_campground_age_bands want 2 rows, got %', v_n;
  END IF;

  v_bands := public.campground_age_bands_snapshot(v_park);
  IF jsonb_array_length(v_bands) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'snapshot want 2 bands, got %', v_bands;
  END IF;
  RAISE NOTICE 'ok owner set valid bands';

  -- Inactive park bands (owner write) so anon/public read can be asserted.
  PERFORM public.set_campground_age_bands(v_inactive, v_valid_bands);

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  -- -------------------------------------------------------------------------
  -- Bad paths: overlap, gap, negative amount, atomic rollback.
  -- -------------------------------------------------------------------------
  BEGIN
    INSERT INTO public.campground_age_bands (
      campground_id, code, age_range, nightly_amount
    ) VALUES (
      v_other_park, 'overlap', int4range(0, 10, '[)'), 1
    );
    INSERT INTO public.campground_age_bands (
      campground_id, code, age_range, nightly_amount
    ) VALUES (
      v_other_park, 'overlap2', int4range(5, 16, '[)'), 1
    );
    RAISE EXCEPTION 'overlapping age ranges must be rejected';
  EXCEPTION
    WHEN exclusion_violation THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '23P01' THEN
        RAISE EXCEPTION 'overlap want exclusion_violation, got % / %', err_state, err_msg;
      END IF;
  END;
  DELETE FROM public.campground_age_bands WHERE campground_id = v_other_park;
  RAISE NOTICE 'ok overlapping ranges rejected';

  BEGIN
    INSERT INTO public.campground_age_bands (
      campground_id, code, age_range, nightly_amount
    ) VALUES
      (v_other_park, 'young', int4range(0, 6, '[)'), 0),
      (v_other_park, 'older', int4range(8, 16, '[)'), 8);
    SET CONSTRAINTS campground_age_bands_coverage IMMEDIATE;
    RAISE EXCEPTION 'gapped age ranges must be rejected';
  EXCEPTION
    WHEN check_violation THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF err_detail IS DISTINCT FROM 'age_gap' THEN
        RAISE EXCEPTION 'gap want DETAIL age_gap, got %', err_detail;
      END IF;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS
        err_state = RETURNED_SQLSTATE,
        err_msg = MESSAGE_TEXT,
        err_detail = PG_EXCEPTION_DETAIL;
      IF err_detail IS DISTINCT FROM 'age_gap' THEN
        RAISE EXCEPTION 'gap want age_gap, got % / % / %', err_state, err_msg, err_detail;
      END IF;
  END;
  DELETE FROM public.campground_age_bands WHERE campground_id = v_other_park;
  SET CONSTRAINTS campground_age_bands_coverage DEFERRED;
  RAISE NOTICE 'ok gapped ranges rejected';

  BEGIN
    INSERT INTO public.campground_age_bands (
      campground_id, code, age_range, nightly_amount
    ) VALUES (
      v_other_park, 'neg', int4range(0, 16, '[)'), -1
    );
    RAISE EXCEPTION 'negative nightly_amount must be rejected';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '23514' THEN
        RAISE EXCEPTION 'negative amount want check_violation, got % / %', err_state, err_msg;
      END IF;
  END;
  RAISE NOTICE 'ok negative nightly_amount rejected';

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);

  BEGIN
    PERFORM public.set_campground_age_bands(
      v_park,
      jsonb_build_array(
        jsonb_build_object(
          'code', 'infant', 'age_min', 0, 'age_max', 6,
          'nightly_amount', -5, 'counts_toward_capacity', false,
          'counts_toward_included', false
        ),
        jsonb_build_object(
          'code', 'child', 'age_min', 6, 'age_max', 16,
          'nightly_amount', 8, 'counts_toward_capacity', true,
          'counts_toward_included', true
        )
      )
    );
    RAISE EXCEPTION 'set_campground_age_bands must reject negative nightly_amount';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS
        err_state = RETURNED_SQLSTATE,
        err_detail = PG_EXCEPTION_DETAIL;
      IF err_detail IS DISTINCT FROM 'invalid_bands' THEN
        RAISE EXCEPTION 'negative RPC amount want invalid_bands, got % / %',
          err_state, err_detail;
      END IF;
  END;

  BEGIN
    PERFORM public.set_campground_age_bands(
      v_park,
      jsonb_build_array(
        jsonb_build_object(
          'code', 'infant', 'age_min', 0, 'age_max', 6,
          'nightly_amount', 0, 'counts_toward_capacity', false,
          'counts_toward_included', false
        ),
        jsonb_build_object(
          'code', 'child', 'age_min', 8, 'age_max', 16,
          'nightly_amount', 8, 'counts_toward_capacity', true,
          'counts_toward_included', true
        )
      )
    );
    RAISE EXCEPTION 'set_campground_age_bands must reject gaps';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF err_detail IS DISTINCT FROM 'age_gap' THEN
        RAISE EXCEPTION 'gapped replace want age_gap, got %', err_detail;
      END IF;
  END;

  BEGIN
    PERFORM public.set_campground_age_bands(
      v_park,
      jsonb_build_array(
        jsonb_build_object(
          'code', 'a', 'age_min', 0, 'age_max', 10,
          'nightly_amount', 1, 'counts_toward_capacity', true,
          'counts_toward_included', true
        ),
        jsonb_build_object(
          'code', 'b', 'age_min', 5, 'age_max', 16,
          'nightly_amount', 2, 'counts_toward_capacity', true,
          'counts_toward_included', true
        )
      )
    );
    RAISE EXCEPTION 'set_campground_age_bands must reject overlapping replace';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF err_detail IS DISTINCT FROM 'age_gap' THEN
        RAISE EXCEPTION 'overlapping replace want age_gap, got %', err_detail;
      END IF;
  END;

  SELECT string_agg(b.code, ',' ORDER BY lower(b.age_range), b.code)
    INTO v_codes
  FROM public.campground_age_bands AS b
  WHERE b.campground_id = v_park;
  IF v_codes IS DISTINCT FROM 'infant,child' THEN
    RAISE EXCEPTION 'failed replace must roll back atomically, got %', v_codes;
  END IF;
  RAISE NOTICE 'ok non-contiguous replace rolled back atomically';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  -- -------------------------------------------------------------------------
  -- Pricing, capacity, no-bands fallback, party validation.
  -- -------------------------------------------------------------------------
  v_bands := public.campground_age_bands_snapshot(v_park);

  v_cap := public.stay_party_capacity_count(NULL, 2, ARRAY[3]::smallint[], v_bands);
  IF v_cap IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'infant counts_toward_capacity=false must be excluded, got %', v_cap;
  END IF;

  v_cap := public.stay_party_capacity_count(NULL, 2, ARRAY[8]::smallint[], v_bands);
  IF v_cap IS DISTINCT FROM 3 THEN
    RAISE EXCEPTION 'capacity-counting child must add 1, got %', v_cap;
  END IF;

  v_match := public.campground_matching_site_min_price(
    v_park, '{}'::smallint[], '{}'::text[], NULL, NULL, NULL, ARRAY[]::text[],
    NULL, NULL, NULL, NULL, 2, ARRAY[3]::smallint[], NULL
  ) IS NOT NULL;
  IF v_match IS NOT TRUE THEN
    RAISE EXCEPTION 'max_guests=2 must accept 2 adults + infant excluded from capacity';
  END IF;

  v_match := public.campground_matching_site_min_price(
    v_park, '{}'::smallint[], '{}'::text[], NULL, NULL, NULL, ARRAY[]::text[],
    NULL, NULL, NULL, NULL, 2, ARRAY[8]::smallint[], NULL
  ) IS NOT NULL;
  IF v_match IS NOT FALSE THEN
    RAISE EXCEPTION 'max_guests=2 must reject 2 adults + capacity-counting child';
  END IF;
  RAISE NOTICE 'ok counts_toward_capacity excluded from max_guests';

  -- 1 adult, included=2 → 1 leftover slot. Children 7 ($5) and 8 ($12):
  -- highest-rate-first frees the $12 child and charges $5.
  v_amount := public.site_party_nightly_surcharge(
    '{"perPerson":{"amount":10,"included":2}}'::jsonb,
    NULL, 1, ARRAY[7, 8]::smallint[],
    '[
      {"age_min":0,"age_max":8,"nightly_amount":5,"counts_toward_included":true},
      {"age_min":8,"age_max":16,"nightly_amount":12,"counts_toward_included":true}
    ]'::jsonb
  );
  IF v_amount IS DISTINCT FROM 5 THEN
    RAISE EXCEPTION 'highest-rate-first included slot want surcharge 5, got %', v_amount;
  END IF;
  RAISE NOTICE 'ok highest-rate-first included allocation';

  v_cap := public.stay_party_capacity_count(3, NULL, NULL, '[]'::jsonb);
  IF v_cap IS DISTINCT FROM 3 THEN
    RAISE EXCEPTION 'no-bands capacity must equal legacy guest_count, got %', v_cap;
  END IF;
  v_cap := public.stay_party_capacity_count(NULL, 2, ARRAY[8]::smallint[], '[]'::jsonb);
  IF v_cap IS DISTINCT FROM 3 THEN
    RAISE EXCEPTION 'no-bands party capacity must equal total guests, got %', v_cap;
  END IF;
  v_amount := public.site_party_nightly_surcharge(
    '{"perPerson":{"amount":10,"included":2}}'::jsonb,
    3, NULL, NULL, '[]'::jsonb
  );
  IF v_amount IS DISTINCT FROM 10 THEN
    RAISE EXCEPTION 'no-bands surcharge must match legacy guest_count, got %', v_amount;
  END IF;
  v_amount := public.site_party_nightly_surcharge(
    '{"perPerson":{"amount":10,"included":2}}'::jsonb,
    NULL, 2, ARRAY[8]::smallint[], '[]'::jsonb
  );
  IF v_amount IS DISTINCT FROM 10 THEN
    RAISE EXCEPTION 'no-bands party surcharge must treat children as adults, got %', v_amount;
  END IF;
  RAISE NOTICE 'ok no-bands fallback to legacy guest_count';

  SELECT p.ok, p.reason INTO v_ok, v_reason
  FROM public.normalize_stay_party(NULL, 2, ARRAY[-1]::smallint[]) AS p;
  IF v_ok IS NOT FALSE OR v_reason IS DISTINCT FROM 'invalid_party' THEN
    RAISE EXCEPTION 'age -1 must be invalid_party, got % / %', v_ok, v_reason;
  END IF;
  SELECT p.ok, p.reason INTO v_ok, v_reason
  FROM public.normalize_stay_party(NULL, 2, ARRAY[18]::smallint[]) AS p;
  IF v_ok IS NOT FALSE OR v_reason IS DISTINCT FROM 'invalid_party' THEN
    RAISE EXCEPTION 'age 18 must be invalid_party, got % / %', v_ok, v_reason;
  END IF;
  SELECT p.ok, p.reason INTO v_ok, v_reason
  FROM public.normalize_stay_party(
    NULL, 1, ARRAY[1,2,3,4,5,6,7,8,9]::smallint[]
  ) AS p;
  IF v_ok IS NOT FALSE OR v_reason IS DISTINCT FROM 'invalid_party' THEN
    RAISE EXCEPTION '9 children must be invalid_party, got % / %', v_ok, v_reason;
  END IF;
  SELECT p.ok, p.reason INTO v_ok, v_reason
  FROM public.normalize_stay_party(NULL, 0, ARRAY[]::smallint[]) AS p;
  IF v_ok IS NOT FALSE OR v_reason IS DISTINCT FROM 'invalid_party' THEN
    RAISE EXCEPTION '0 adults must be invalid_party, got % / %', v_ok, v_reason;
  END IF;
  SELECT p.ok, p.reason INTO v_ok, v_reason
  FROM public.normalize_stay_party(NULL, 20, ARRAY[1]::smallint[]) AS p;
  IF v_ok IS NOT FALSE OR v_reason IS DISTINCT FROM 'invalid_party' THEN
    RAISE EXCEPTION 'party of 21 must be invalid_party, got % / %', v_ok, v_reason;
  END IF;
  SELECT p.ok INTO v_ok
  FROM public.normalize_stay_party(0, NULL, NULL) AS p;
  IF v_ok IS NOT FALSE THEN
    RAISE EXCEPTION 'legacy guest_count 0 must be rejected';
  END IF;
  SELECT p.ok, p.guest_total INTO v_ok, v_cap
  FROM public.normalize_stay_party(NULL, 1, ARRAY[]::smallint[]) AS p;
  IF v_ok IS NOT TRUE OR v_cap IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION '1 adult party must be valid, got % / %', v_ok, v_cap;
  END IF;
  RAISE NOTICE 'ok party validation rejections';

  -- #166 cleanup: zero/non-positive alias keys must not hide a later usable key.
  v_amount := public.site_per_person_surcharge(
    '{"perPerson":{"amount":0},"per_person":{"amount":5}}'::jsonb,
    2
  );
  IF v_amount IS DISTINCT FROM 10 THEN
    RAISE EXCEPTION 'legacy surcharge must fall through amount 0, got %', v_amount;
  END IF;
  v_amount := public.site_per_person_surcharge(
    '{"perPerson":{"amount":-3},"per-person":{"amount":4,"included":1}}'::jsonb,
    2
  );
  IF v_amount IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION 'legacy surcharge must fall through negative amount, got %', v_amount;
  END IF;
  v_amount := public.site_party_nightly_surcharge(
    '{"perPerson":{"amount":0,"included":1},"per_person":{"amount":10,"included":1}}'::jsonb,
    NULL, 2, ARRAY[]::smallint[],
    '[{"age_min":0,"age_max":16,"nightly_amount":8,"counts_toward_included":true}]'::jsonb
  );
  IF v_amount IS DISTINCT FROM 10 THEN
    RAISE EXCEPTION 'banded surcharge must fall through amount 0 to later alias, got %', v_amount;
  END IF;
  v_amount := public.site_party_nightly_surcharge(
    '{"perPerson":{"included":4,"amount":0}}'::jsonb,
    NULL, 1, ARRAY[8]::smallint[],
    '[{"age_min":0,"age_max":16,"nightly_amount":10,"counts_toward_included":true}]'::jsonb
  );
  IF v_amount IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'included slots ignored when perPerson.amount is 0, got %', v_amount;
  END IF;
  RAISE NOTICE 'ok surcharge alias fallback';

  -- -------------------------------------------------------------------------
  -- RLS: anon read on inactive park; writes denied for non-managers.
  -- -------------------------------------------------------------------------
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);

  SELECT count(*) INTO v_n
  FROM public.campground_age_bands
  WHERE campground_id = v_park;
  IF v_n IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'anon must read bands on active park, got %', v_n;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.campground_age_bands
  WHERE campground_id = v_inactive;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'anon must not read bands on inactive park, got %', v_n;
  END IF;

  BEGIN
    PERFORM public.set_campground_age_bands(v_park, '[]'::jsonb);
    RAISE EXCEPTION 'anon must not execute set_campground_age_bands';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'anon set_campground_age_bands want 42501, got % / %',
          err_state, err_msg;
      END IF;
  END;
  RAISE NOTICE 'ok anon read active / denied inactive';

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);

  SELECT count(*) INTO v_n
  FROM public.campground_age_bands
  WHERE campground_id = v_inactive;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'guest must not read bands on inactive park, got %', v_n;
  END IF;

  BEGIN
    INSERT INTO public.campground_age_bands (
      campground_id, code, age_range, nightly_amount
    ) VALUES (
      v_park, 'guest', int4range(0, 16, '[)'), 1
    );
    RAISE EXCEPTION 'non-manager INSERT must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'guest INSERT want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  UPDATE public.campground_age_bands
  SET nightly_amount = 99
  WHERE campground_id = v_park;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'non-manager UPDATE must affect 0 rows, got %', v_n;
  END IF;

  DELETE FROM public.campground_age_bands WHERE campground_id = v_park;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'non-manager DELETE must affect 0 rows, got %', v_n;
  END IF;

  BEGIN
    PERFORM public.set_campground_age_bands(v_park, '[]'::jsonb);
    RAISE EXCEPTION 'non-manager set_campground_age_bands must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      GET STACKED DIAGNOSTICS err_msg = MESSAGE_TEXT;
      IF err_msg IS DISTINCT FROM 'park_ops required' THEN
        RAISE EXCEPTION 'guest RPC want park_ops required, got %', err_msg;
      END IF;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state = '42501' AND err_msg = 'park_ops required' THEN
        NULL;
      ELSE
        RAISE EXCEPTION 'guest RPC denial unexpected % / %', err_state, err_msg;
      END IF;
  END;
  RAISE NOTICE 'ok non-manager writes denied';

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', other_jwt, true);

  SELECT count(*) INTO v_n
  FROM public.campground_age_bands
  WHERE campground_id = v_inactive;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'other-park manager must not read bands on inactive park, got %', v_n;
  END IF;

  BEGIN
    INSERT INTO public.campground_age_bands (
      campground_id, code, age_range, nightly_amount
    ) VALUES (
      v_park, 'other', int4range(0, 16, '[)'), 1
    );
    RAISE EXCEPTION 'other-park manager INSERT must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'other-park INSERT want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  UPDATE public.campground_age_bands
  SET nightly_amount = 77
  WHERE campground_id = v_park;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'other-park manager UPDATE must affect 0 rows, got %', v_n;
  END IF;

  DELETE FROM public.campground_age_bands WHERE campground_id = v_park;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'other-park manager DELETE must affect 0 rows, got %', v_n;
  END IF;

  BEGIN
    PERFORM public.set_campground_age_bands(v_park, '[]'::jsonb);
    RAISE EXCEPTION 'other-park manager set_campground_age_bands must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      GET STACKED DIAGNOSTICS err_msg = MESSAGE_TEXT;
      IF err_msg IS DISTINCT FROM 'park_ops required' THEN
        RAISE EXCEPTION 'other-park RPC want park_ops required, got %', err_msg;
      END IF;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state = '42501' AND err_msg = 'park_ops required' THEN
        NULL;
      ELSE
        RAISE EXCEPTION 'other-park RPC denial unexpected % / %', err_state, err_msg;
      END IF;
  END;
  RAISE NOTICE 'ok other-park manager writes denied';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  SELECT nightly_amount INTO v_amount
  FROM public.campground_age_bands
  WHERE campground_id = v_park AND code = 'child';
  IF v_amount IS DISTINCT FROM 8 THEN
    RAISE EXCEPTION 'denied writes must leave child band amount 8, got %', v_amount;
  END IF;

  RAISE NOTICE
    'age bands smoke passed (bad paths, capacity/pricing, party validation, RLS)';
END;
$smoke$;

ROLLBACK;

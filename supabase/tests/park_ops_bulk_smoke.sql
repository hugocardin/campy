-- Park-ops bulk RPC SQL smoke (#90 slice 1).
--
-- Authorization (owner / support admin vs unauthorized user), cross-campground
-- rejection, booking-conflict refusal with structured details, atomic rollback
-- on invalid rows, and audit log writes plus RLS.
-- Needs 20261224090000_park_ops_bulk_rpcs_slice1.sql.
-- Seeds park rows inside one transaction, then ROLLBACKs.
--
-- Run via: npm run test:sql-smoke  (= sequential *_smoke.sql on the local fixture)
-- Do not run against the shared/live Supabase project.

BEGIN;

DO $smoke$
DECLARE
  v_owner uuid := 'a0900001-0000-4000-8000-000000000001';
  v_other_owner uuid := 'a0900001-0000-4000-8000-000000000002';
  v_guest uuid := 'a0900001-0000-4000-8000-000000000003';
  v_admin uuid := 'a0900001-0000-4000-8000-000000000004';
  v_park uuid := 'a0900001-0000-4000-8000-000000000010';
  v_other_park uuid := 'a0900001-0000-4000-8000-000000000011';
  v_site_a uuid := 'a0900001-0000-4000-8000-000000000021';
  v_site_b uuid := 'a0900001-0000-4000-8000-000000000022';
  v_other_site uuid := 'a0900001-0000-4000-8000-000000000023';
  v_site_c uuid := 'a0900001-0000-4000-8000-000000000024';

  v_owner_role_id integer;
  v_user_role_id integer;
  v_admin_role_id integer;
  v_site_type_id integer;
  v_confirmed_id integer;

  owner_jwt text;
  other_owner_jwt text;
  guest_jwt text;
  admin_jwt text;
  anon_jwt text := json_build_object('role', 'anon')::text;

  v_in date;
  v_out date;
  v_block_in date;
  v_block_out date;
  v_booking uuid;
  v_preview jsonb;
  v_apply jsonb;
  v_price numeric;
  v_rules jsonb;
  v_n bigint;
  v_audit uuid;
  v_block uuid;
  v_block_2 uuid;
  v_pending_booking uuid;
  v_shift_in date;
  v_deep jsonb;
  v_i integer;
  err_state text;
  err_msg text;
BEGIN
  SELECT ur.id INTO v_owner_role_id FROM public.user_roles AS ur WHERE ur.code = 'owner';
  SELECT ur.id INTO v_user_role_id FROM public.user_roles AS ur WHERE ur.code = 'user';
  SELECT ur.id INTO v_admin_role_id FROM public.user_roles AS ur WHERE ur.code = 'admin';
  SELECT st.id INTO v_site_type_id FROM public.site_types AS st WHERE st.code = 'RV' LIMIT 1;
  SELECT bs.id INTO v_confirmed_id FROM public.booking_statuses AS bs WHERE bs.name = 'confirmed';

  IF v_owner_role_id IS NULL OR v_user_role_id IS NULL OR v_admin_role_id IS NULL THEN
    RAISE EXCEPTION 'user_roles missing owner/user/admin';
  END IF;
  IF v_site_type_id IS NULL THEN
    RAISE EXCEPTION 'site_types missing RV';
  END IF;
  IF v_confirmed_id IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing confirmed';
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO auth.users (id, email) VALUES
    (v_owner, 'bulk-smoke-owner@example.com'),
    (v_other_owner, 'bulk-smoke-other-owner@example.com'),
    (v_guest, 'bulk-smoke-guest@example.com'),
    (v_admin, 'bulk-smoke-admin@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_owner, v_owner_role_id, 'Bulk Smoke Owner', 'bulk-smoke-owner@example.com'),
    (v_other_owner, v_owner_role_id, 'Bulk Smoke Other Owner', 'bulk-smoke-other-owner@example.com'),
    (v_guest, v_user_role_id, 'Bulk Smoke Guest', 'bulk-smoke-guest@example.com'),
    (v_admin, v_admin_role_id, 'Bulk Smoke Admin', 'bulk-smoke-admin@example.com')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        deleted_at = NULL;

  INSERT INTO public.campgrounds (
    id, owner_id, name, city, province, country, location, active,
    currency, commission_type_id, commission_value
  ) VALUES
    (
      v_park, v_owner, 'Bulk Smoke Park', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.16, 49.71), 4326)::public.geography,
      true, 'CAD', 1, 0
    ),
    (
      v_other_park, v_other_owner, 'Bulk Smoke Other Park', 'Banff', 'AB', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.11, 49.31), 4326)::public.geography,
      true, 'CAD', 1, 0
    )
  ON CONFLICT (id) DO UPDATE
    SET owner_id = EXCLUDED.owner_id,
        active = EXCLUDED.active;

  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length
  ) VALUES
    (v_site_a, v_park, 'BK-A', v_site_type_id, 40, '{}'::jsonb, 4, 'BACK_IN', 40),
    (v_site_b, v_park, 'BK-B', v_site_type_id, 50, '{}'::jsonb, 4, 'BACK_IN', 40),
    (v_site_c, v_park, 'BK-C', v_site_type_id, 55, '{}'::jsonb, 4, 'BACK_IN', 40),
    (v_other_site, v_other_park, 'BK-X', v_site_type_id, 60, '{}'::jsonb, 4, 'BACK_IN', 40)
  ON CONFLICT (id) DO UPDATE
    SET campground_id = EXCLUDED.campground_id,
        price_per_night_base = EXCLUDED.price_per_night_base,
        pricing_rules = EXCLUDED.pricing_rules;

  owner_jwt := json_build_object('sub', v_owner::text, 'role', 'authenticated')::text;
  other_owner_jwt := json_build_object('sub', v_other_owner::text, 'role', 'authenticated')::text;
  guest_jwt := json_build_object('sub', v_guest::text, 'role', 'authenticated')::text;
  admin_jwt := json_build_object('sub', v_admin::text, 'role', 'authenticated')::text;

  v_in := (timezone('utc', now()))::date + 30;
  v_out := v_in + 2;
  v_block_in := v_in + 10;
  v_block_out := v_block_in + 2;

  -- -------------------------------------------------------------------------
  -- Unauthorized callers cannot preview or apply.
  -- -------------------------------------------------------------------------
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  BEGIN
    PERFORM public.preview_bulk_site_pricing_rules(
      v_park,
      jsonb_build_array(jsonb_build_object('site_id', v_site_a, 'price_per_night_base', 45))
    );
    RAISE EXCEPTION 'guest preview pricing must be rejected';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'guest preview pricing want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  PERFORM set_config('request.jwt.claims', other_owner_jwt, true);
  BEGIN
    PERFORM public.apply_bulk_site_pricing_rules(
      v_park,
      jsonb_build_array(jsonb_build_object('site_id', v_site_a, 'price_per_night_base', 45))
    );
    RAISE EXCEPTION 'other owner apply pricing must be rejected';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'other owner apply pricing want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);
  BEGIN
    PERFORM public.preview_bulk_site_availability_blocks(
      v_park,
      jsonb_build_array(
        jsonb_build_object(
          'op', 'create',
          'site_id', v_site_a,
          'starts_on', v_block_in,
          'ends_on', v_block_out
        )
      )
    );
    RAISE EXCEPTION 'anon preview availability must be rejected';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'anon preview availability want 42501, got % / %', err_state, err_msg;
      END IF;
  END;
  RAISE NOTICE 'ok unauthorized callers rejected';

  -- -------------------------------------------------------------------------
  -- Owner preview + apply pricing writes the site and an audit row.
  -- -------------------------------------------------------------------------
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);

  v_preview := public.preview_bulk_site_pricing_rules(
    v_park,
    jsonb_build_array(
      jsonb_build_object(
        'site_id', v_site_a,
        'price_per_night_base', 45,
        'pricing_rules', jsonb_build_object('weekend', jsonb_build_object('amount', 55))
      )
    )
  );
  IF coalesce((v_preview->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'owner pricing preview want ok, got %', v_preview;
  END IF;
  IF (v_preview->'changes'->0->>'old_price_per_night_base')::numeric IS DISTINCT FROM 40 THEN
    RAISE EXCEPTION 'owner pricing preview want old price 40, got %', v_preview;
  END IF;

  SELECT s.price_per_night_base INTO v_price FROM public.sites AS s WHERE s.id = v_site_a;
  IF v_price IS DISTINCT FROM 40 THEN
    RAISE EXCEPTION 'pricing preview must not write, got %', v_price;
  END IF;

  v_apply := public.apply_bulk_site_pricing_rules(
    v_park,
    jsonb_build_array(
      jsonb_build_object(
        'site_id', v_site_a,
        'price_per_night_base', 45,
        'pricing_rules', jsonb_build_object('weekend', jsonb_build_object('amount', 55))
      )
    )
  );
  IF coalesce((v_apply->>'ok')::boolean, false) IS NOT TRUE
     OR coalesce((v_apply->>'applied')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'owner pricing apply want applied, got %', v_apply;
  END IF;
  v_audit := (v_apply->>'audit_id')::uuid;
  IF v_audit IS NULL THEN
    RAISE EXCEPTION 'owner pricing apply missing audit_id';
  END IF;

  SELECT s.price_per_night_base, s.pricing_rules
    INTO v_price, v_rules
  FROM public.sites AS s WHERE s.id = v_site_a;
  IF v_price IS DISTINCT FROM 45 THEN
    RAISE EXCEPTION 'owner pricing apply want price 45, got %', v_price;
  END IF;
  IF v_rules->'weekend'->>'amount' IS DISTINCT FROM '55' THEN
    RAISE EXCEPTION 'owner pricing apply want weekend amount 55, got %', v_rules;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.park_ops_bulk_audit AS a
  WHERE a.id = v_audit
    AND a.applied_by = v_owner
    AND a.campground_id = v_park
    AND a.action_type = 'bulk_pricing_rules';
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'owner must read own park pricing audit row';
  END IF;
  RAISE NOTICE 'ok owner pricing preview/apply + audit';

  -- Support admin can apply on any park.
  PERFORM set_config('request.jwt.claims', admin_jwt, true);
  v_apply := public.apply_bulk_site_pricing_rules(
    v_park,
    jsonb_build_array(
      jsonb_build_object('site_id', v_site_b, 'price_per_night_base', 52)
    )
  );
  IF coalesce((v_apply->>'applied')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'support admin pricing apply want applied, got %', v_apply;
  END IF;
  SELECT s.price_per_night_base INTO v_price FROM public.sites AS s WHERE s.id = v_site_b;
  IF v_price IS DISTINCT FROM 52 THEN
    RAISE EXCEPTION 'support admin pricing apply want price 52, got %', v_price;
  END IF;
  RAISE NOTICE 'ok support admin pricing apply';

  -- -------------------------------------------------------------------------
  -- Cross-campground site is rejected and writes nothing.
  -- -------------------------------------------------------------------------
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  v_apply := public.apply_bulk_site_pricing_rules(
    v_park,
    jsonb_build_array(
      jsonb_build_object('site_id', v_site_a, 'price_per_night_base', 70),
      jsonb_build_object('site_id', v_other_site, 'price_per_night_base', 71)
    )
  );
  IF coalesce((v_apply->>'ok')::boolean, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'cross-campground pricing apply want ok false, got %', v_apply;
  END IF;
  IF v_apply->'invalid'->0->>'reason' IS DISTINCT FROM 'cross_campground'
     AND v_apply->'invalid'->1->>'reason' IS DISTINCT FROM 'cross_campground' THEN
    RAISE EXCEPTION 'cross-campground pricing want reason cross_campground, got %', v_apply;
  END IF;
  SELECT s.price_per_night_base INTO v_price FROM public.sites AS s WHERE s.id = v_site_a;
  IF v_price IS DISTINCT FROM 45 THEN
    RAISE EXCEPTION 'cross-campground pricing must roll back site A, got %', v_price;
  END IF;
  SELECT s.price_per_night_base INTO v_price FROM public.sites AS s WHERE s.id = v_other_site;
  IF v_price IS DISTINCT FROM 60 THEN
    RAISE EXCEPTION 'cross-campground pricing must not change other park, got %', v_price;
  END IF;
  RAISE NOTICE 'ok cross-campground pricing rejected';

  -- -------------------------------------------------------------------------
  -- Invalid row rolls back the whole pricing batch and writes no audit.
  -- -------------------------------------------------------------------------
  SELECT count(*) INTO v_n FROM public.park_ops_bulk_audit AS a WHERE a.campground_id = v_park;
  v_apply := public.apply_bulk_site_pricing_rules(
    v_park,
    jsonb_build_array(
      jsonb_build_object('site_id', v_site_a, 'price_per_night_base', 80),
      jsonb_build_object('site_id', v_site_b, 'price_per_night_base', -1)
    )
  );
  IF coalesce((v_apply->>'ok')::boolean, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'invalid pricing batch want ok false, got %', v_apply;
  END IF;
  SELECT s.price_per_night_base INTO v_price FROM public.sites AS s WHERE s.id = v_site_a;
  IF v_price IS DISTINCT FROM 45 THEN
    RAISE EXCEPTION 'invalid pricing batch must leave site A at 45, got %', v_price;
  END IF;
  SELECT s.price_per_night_base INTO v_price FROM public.sites AS s WHERE s.id = v_site_b;
  IF v_price IS DISTINCT FROM 52 THEN
    RAISE EXCEPTION 'invalid pricing batch must leave site B at 52, got %', v_price;
  END IF;
  SELECT count(*) INTO v_n
  FROM public.park_ops_bulk_audit AS a
  WHERE a.campground_id = v_park;
  IF v_n IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'invalid pricing batch must not write audit, got %', v_n;
  END IF;
  RAISE NOTICE 'ok pricing atomic rollback';

  v_deep := '{}'::jsonb;
  FOR v_i IN 1..40 LOOP
    v_deep := jsonb_build_object('n', v_deep);
  END LOOP;
  v_apply := public.apply_bulk_site_pricing_rules(
    v_park,
    jsonb_build_array(
      jsonb_build_object('site_id', v_site_a, 'pricing_rules', v_deep)
    )
  );
  IF coalesce((v_apply->>'ok')::boolean, true) IS NOT FALSE
     OR v_apply->'invalid'->0->>'reason' IS DISTINCT FROM 'pricing_rules_too_deep' THEN
    RAISE EXCEPTION 'deep pricing_rules want pricing_rules_too_deep, got %', v_apply;
  END IF;
  RAISE NOTICE 'ok deep pricing_rules rejected';

  -- -------------------------------------------------------------------------
  -- Confirmed booking conflict is refused with structured details.
  -- -------------------------------------------------------------------------
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT c.id INTO v_booking
  FROM public.create_booking(v_site_a, v_in, v_out, NULL, 2) AS c;
  IF v_booking IS NULL THEN
    RAISE EXCEPTION 'create_booking for conflict setup returned no row';
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.bookings
  SET status_id = v_confirmed_id,
      hold_expires_at = NULL,
      updated_at = clock_timestamp()
  WHERE id = v_booking;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  v_apply := public.apply_bulk_site_availability_blocks(
    v_park,
    jsonb_build_array(
      jsonb_build_object(
        'op', 'create',
        'site_id', v_site_a,
        'starts_on', v_in,
        'ends_on', v_out,
        'note', 'conflict with confirmed stay'
      )
    )
  );
  IF coalesce((v_apply->>'ok')::boolean, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'confirmed booking conflict want ok false, got %', v_apply;
  END IF;
  IF v_apply->'conflicts'->0->>'kind' IS DISTINCT FROM 'booking'
     OR v_apply->'conflicts'->0->>'status' IS DISTINCT FROM 'confirmed'
     OR (v_apply->'conflicts'->0->>'booking_id')::uuid IS DISTINCT FROM v_booking THEN
    RAISE EXCEPTION 'confirmed booking conflict want structured details, got %', v_apply;
  END IF;
  SELECT count(*) INTO v_n
  FROM public.site_availability_blocks AS b
  WHERE b.site_id = v_site_a;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'confirmed booking conflict must not insert a block, got %', v_n;
  END IF;
  RAISE NOTICE 'ok confirmed booking conflict refused';

  -- Happy-path availability apply + audit.
  v_apply := public.apply_bulk_site_availability_blocks(
    v_park,
    jsonb_build_array(
      jsonb_build_object(
        'op', 'create',
        'site_id', v_site_b,
        'starts_on', v_block_in,
        'ends_on', v_block_out,
        'note', 'owner hold'
      )
    )
  );
  IF coalesce((v_apply->>'applied')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'owner availability apply want applied, got %', v_apply;
  END IF;
  SELECT b.id INTO v_block
  FROM public.site_availability_blocks AS b
  WHERE b.site_id = v_site_b
    AND b.starts_on = v_block_in
    AND b.ends_on = v_block_out;
  IF v_block IS NULL THEN
    RAISE EXCEPTION 'owner availability apply did not insert the block';
  END IF;
  IF (v_apply->'changes'->0->>'block_id')::uuid IS DISTINCT FROM v_block THEN
    RAISE EXCEPTION 'owner availability apply want created block_id %, got %',
      v_block, v_apply;
  END IF;
  SELECT count(*) INTO v_n
  FROM public.park_ops_bulk_audit AS a
  WHERE a.id = (v_apply->>'audit_id')::uuid
    AND a.action_type = 'bulk_availability_blocks'
    AND a.applied_by = v_owner;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'owner availability apply must write audit';
  END IF;
  RAISE NOTICE 'ok owner availability apply + audit';

  -- Invalid availability row rolls back a valid sibling create.
  v_apply := public.apply_bulk_site_availability_blocks(
    v_park,
    jsonb_build_array(
      jsonb_build_object(
        'op', 'create',
        'site_id', v_site_a,
        'starts_on', v_block_in,
        'ends_on', v_block_out
      ),
      jsonb_build_object(
        'op', 'create',
        'site_id', v_other_site,
        'starts_on', v_block_in,
        'ends_on', v_block_out
      )
    )
  );
  IF coalesce((v_apply->>'ok')::boolean, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'cross-campground availability apply want ok false, got %', v_apply;
  END IF;
  SELECT count(*) INTO v_n
  FROM public.site_availability_blocks AS b
  WHERE b.site_id = v_site_a;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'cross-campground availability must not insert site A block, got %', v_n;
  END IF;
  RAISE NOTICE 'ok availability atomic rollback';

  -- Pending hold also conflicts, with structured details.
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT c.id INTO v_pending_booking
  FROM public.create_booking(v_site_c, v_in, v_out, NULL, 2) AS c;
  IF v_pending_booking IS NULL THEN
    RAISE EXCEPTION 'pending create_booking returned no row';
  END IF;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  v_apply := public.apply_bulk_site_availability_blocks(
    v_park,
    jsonb_build_array(
      jsonb_build_object(
        'op', 'create',
        'site_id', v_site_c,
        'starts_on', v_in,
        'ends_on', v_out
      )
    )
  );
  IF coalesce((v_apply->>'ok')::boolean, true) IS NOT FALSE
     OR v_apply->'conflicts'->0->>'kind' IS DISTINCT FROM 'booking'
     OR v_apply->'conflicts'->0->>'status' IS DISTINCT FROM 'pending'
     OR (v_apply->'conflicts'->0->>'booking_id')::uuid IS DISTINCT FROM v_pending_booking THEN
    RAISE EXCEPTION 'pending booking conflict want structured details, got %', v_apply;
  END IF;
  RAISE NOTICE 'ok pending booking conflict refused';

  -- Update may clear a note with explicit null, and a later delete removes the row.
  v_apply := public.apply_bulk_site_availability_blocks(
    v_park,
    jsonb_build_array(
      jsonb_build_object(
        'op', 'update',
        'block_id', v_block,
        'starts_on', v_block_in,
        'ends_on', v_block_out,
        'note', NULL
      )
    )
  );
  IF coalesce((v_apply->>'applied')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'note-clearing update want applied, got %', v_apply;
  END IF;
  SELECT b.note INTO err_msg
  FROM public.site_availability_blocks AS b
  WHERE b.id = v_block;
  IF err_msg IS NOT NULL THEN
    RAISE EXCEPTION 'explicit note null must clear the note, got %', err_msg;
  END IF;

  -- Shift two adjacent blocks on one site; mid-batch ranges overlap old rows.
  v_shift_in := v_block_in + 20;
  v_apply := public.apply_bulk_site_availability_blocks(
    v_park,
    jsonb_build_array(
      jsonb_build_object(
        'op', 'create',
        'site_id', v_site_c,
        'starts_on', v_shift_in,
        'ends_on', v_shift_in + 4,
        'note', 'first'
      ),
      jsonb_build_object(
        'op', 'create',
        'site_id', v_site_c,
        'starts_on', v_shift_in + 4,
        'ends_on', v_shift_in + 9,
        'note', 'second'
      )
    )
  );
  IF coalesce((v_apply->>'applied')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'adjacent block create want applied, got %', v_apply;
  END IF;
  v_block := (v_apply->'changes'->0->>'block_id')::uuid;
  v_block_2 := (v_apply->'changes'->1->>'block_id')::uuid;
  IF v_block IS NULL OR v_block_2 IS NULL THEN
    RAISE EXCEPTION 'adjacent create missing block ids, got %', v_apply;
  END IF;

  v_apply := public.apply_bulk_site_availability_blocks(
    v_park,
    jsonb_build_array(
      jsonb_build_object(
        'op', 'update',
        'block_id', v_block,
        'starts_on', v_shift_in + 2,
        'ends_on', v_shift_in + 7
      ),
      jsonb_build_object(
        'op', 'update',
        'block_id', v_block_2,
        'starts_on', v_shift_in + 7,
        'ends_on', v_shift_in + 11
      )
    )
  );
  IF coalesce((v_apply->>'applied')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'adjacent block shift want applied, got %', v_apply;
  END IF;
  SELECT count(*) INTO v_n
  FROM public.site_availability_blocks AS b
  WHERE b.site_id = v_site_c
    AND (
      (b.id = v_block AND b.starts_on = v_shift_in + 2 AND b.ends_on = v_shift_in + 7)
      OR (b.id = v_block_2 AND b.starts_on = v_shift_in + 7 AND b.ends_on = v_shift_in + 11)
    );
  IF v_n IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'adjacent block shift did not land final ranges, got %', v_n;
  END IF;

  v_apply := public.apply_bulk_site_availability_blocks(
    v_park,
    jsonb_build_array(
      jsonb_build_object('op', 'delete', 'block_id', v_block),
      jsonb_build_object('op', 'delete', 'block_id', v_block_2)
    )
  );
  IF coalesce((v_apply->>'applied')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'availability delete want applied, got %', v_apply;
  END IF;
  SELECT count(*) INTO v_n
  FROM public.site_availability_blocks AS b
  WHERE b.id IN (v_block, v_block_2);
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'availability delete left rows, got %', v_n;
  END IF;
  RAISE NOTICE 'ok availability update, adjacent shift, and delete';

  -- batch_overlap indexes refer to the original ops array, even after an invalid row.
  v_preview := public.preview_bulk_site_availability_blocks(
    v_park,
    jsonb_build_array(
      jsonb_build_object('op', 'create', 'site_id', 'not-a-uuid'),
      jsonb_build_object(
        'op', 'create',
        'site_id', v_site_c,
        'starts_on', v_shift_in,
        'ends_on', v_shift_in + 3
      ),
      jsonb_build_object(
        'op', 'create',
        'site_id', v_site_c,
        'starts_on', v_shift_in + 1,
        'ends_on', v_shift_in + 4
      )
    )
  );
  IF coalesce((v_preview->>'ok')::boolean, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'batch overlap preview want ok false, got %', v_preview;
  END IF;
  IF v_preview->'conflicts'->0->>'kind' IS DISTINCT FROM 'batch_overlap'
     OR (v_preview->'conflicts'->0->>'index')::integer IS DISTINCT FROM 2
     OR (v_preview->'conflicts'->0->>'other_index')::integer IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'batch overlap want original indexes 2 and 1, got %', v_preview;
  END IF;
  RAISE NOTICE 'ok batch_overlap original indexes';

  -- -------------------------------------------------------------------------
  -- Audit RLS: other owner and guest cannot read this park's rows.
  -- -------------------------------------------------------------------------
  PERFORM set_config('request.jwt.claims', other_owner_jwt, true);
  SELECT count(*) INTO v_n
  FROM public.park_ops_bulk_audit AS a
  WHERE a.campground_id = v_park;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'other owner must not read bulk audit, got %', v_n;
  END IF;

  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT count(*) INTO v_n
  FROM public.park_ops_bulk_audit AS a
  WHERE a.campground_id = v_park;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'guest must not read bulk audit, got %', v_n;
  END IF;

  PERFORM set_config('request.jwt.claims', admin_jwt, true);
  SELECT count(*) INTO v_n
  FROM public.park_ops_bulk_audit AS a
  WHERE a.campground_id = v_park;
  IF v_n < 4 THEN
    RAISE EXCEPTION 'support admin must read park bulk audit, got %', v_n;
  END IF;
  RAISE NOTICE 'ok audit RLS';

  -- Direct client insert into the audit table is denied.
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  BEGIN
    INSERT INTO public.park_ops_bulk_audit (
      applied_by, campground_id, action_type, summary, payload
    ) VALUES (
      v_owner, v_park, 'bulk_pricing_rules', 'spoof', '{}'::jsonb
    );
    RAISE EXCEPTION 'client insert into park_ops_bulk_audit must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'audit insert want 42501, got % / %', err_state, err_msg;
      END IF;
  END;
  RAISE NOTICE 'ok audit client writes denied';
END;
$smoke$;

ROLLBACK;

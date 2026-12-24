-- Park-ops booking site move SQL smoke (#222).
--
-- Authorization, candidate listing, compatibility-warning override, keep-price
-- vs re-quote, hard blocks (min stay, pets, inactive park), double-booking
-- prevention, and audit rows.
-- Needs 20261224110000_park_ops_move_booking_site.sql.
-- Seeds rows inside one transaction, then ROLLBACKs.
--
-- Run via: npm run test:sql-smoke
-- Do not run against the shared/live Supabase project.

BEGIN;

DO $smoke$
DECLARE
  v_owner uuid := 'a2220001-0000-4000-8000-000000000001';
  v_other_owner uuid := 'a2220001-0000-4000-8000-000000000002';
  v_guest uuid := 'a2220001-0000-4000-8000-000000000003';
  v_admin uuid := 'a2220001-0000-4000-8000-000000000004';
  v_park uuid := 'a2220001-0000-4000-8000-000000000010';
  v_other_park uuid := 'a2220001-0000-4000-8000-000000000011';
  v_site_from uuid := 'a2220001-0000-4000-8000-000000000021';
  v_site_keep uuid := 'a2220001-0000-4000-8000-000000000022';
  v_site_warn uuid := 'a2220001-0000-4000-8000-000000000023';
  v_site_busy uuid := 'a2220001-0000-4000-8000-000000000024';
  v_site_min uuid := 'a2220001-0000-4000-8000-000000000025';
  v_site_pets uuid := 'a2220001-0000-4000-8000-000000000026';
  v_site_block uuid := 'a2220001-0000-4000-8000-000000000027';
  v_other_site uuid := 'a2220001-0000-4000-8000-000000000028';
  v_site_hold uuid := 'a2220001-0000-4000-8000-000000000029';
  v_site_expired uuid := 'a2220001-0000-4000-8000-00000000002a';
  v_site_target uuid := 'a2220001-0000-4000-8000-00000000002b';

  v_owner_role_id integer;
  v_user_role_id integer;
  v_admin_role_id integer;
  v_rv_type integer;
  v_tent_type integer;
  v_pending_id integer;
  v_confirmed_id integer;
  v_cancelled_id integer;
  v_category_id integer;
  v_amenity_id uuid;

  owner_jwt text;
  other_owner_jwt text;
  guest_jwt text;
  admin_jwt text;

  v_in date;
  v_out date;
  v_booking uuid;
  v_busy_booking uuid;
  v_hold_booking uuid;
  v_expired_hold uuid;
  v_ended_booking uuid;
  v_blocker_hold uuid;
  v_hold_expires timestamptz;
  v_hold_status integer;
  v_move_id uuid;
  v_site uuid;
  v_total numeric;
  v_kept boolean;
  v_n bigint;
  v_warnings jsonb;
  v_quoted numeric;
  v_from_after uuid;
  v_status integer;
  v_email_sent timestamptz;
  err_state text;
  err_detail text;
BEGIN
  SELECT ur.id INTO v_owner_role_id FROM public.user_roles AS ur WHERE ur.code = 'owner';
  SELECT ur.id INTO v_user_role_id FROM public.user_roles AS ur WHERE ur.code = 'user';
  SELECT ur.id INTO v_admin_role_id FROM public.user_roles AS ur WHERE ur.code = 'admin';
  SELECT st.id INTO v_rv_type FROM public.site_types AS st WHERE st.code = 'RV' LIMIT 1;
  SELECT st.id INTO v_tent_type FROM public.site_types AS st WHERE st.code = 'TENT' LIMIT 1;
  SELECT bs.id INTO v_pending_id FROM public.booking_statuses AS bs WHERE bs.name = 'pending';
  SELECT bs.id INTO v_confirmed_id FROM public.booking_statuses AS bs WHERE bs.name = 'confirmed';
  SELECT bs.id INTO v_cancelled_id FROM public.booking_statuses AS bs WHERE bs.name = 'cancelled';

  IF v_owner_role_id IS NULL OR v_admin_role_id IS NULL OR v_rv_type IS NULL
     OR v_tent_type IS NULL OR v_pending_id IS NULL OR v_confirmed_id IS NULL THEN
    RAISE EXCEPTION 'lookups missing for booking site move smoke';
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO auth.users (id, email) VALUES
    (v_owner, 'move-smoke-owner@example.com'),
    (v_other_owner, 'move-smoke-other-owner@example.com'),
    (v_guest, 'move-smoke-guest@example.com'),
    (v_admin, 'move-smoke-admin@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_owner, v_owner_role_id, 'Move Smoke Owner', 'move-smoke-owner@example.com'),
    (v_other_owner, v_owner_role_id, 'Move Smoke Other', 'move-smoke-other-owner@example.com'),
    (v_guest, v_user_role_id, 'Move Smoke Guest', 'move-smoke-guest@example.com'),
    (v_admin, v_admin_role_id, 'Move Smoke Admin', 'move-smoke-admin@example.com')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        deleted_at = NULL;

  INSERT INTO public.campgrounds (
    id, owner_id, name, city, province, country, location, active,
    currency, commission_type_id, commission_value, timezone
  ) VALUES
    (
      v_park, v_owner, 'Move Smoke Park', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.18, 49.73), 4326)::public.geography,
      true, 'CAD', 1, 0, 'America/Vancouver'
    ),
    (
      v_other_park, v_other_owner, 'Move Smoke Other Park', 'Banff', 'AB', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-115.57, 51.18), 4326)::public.geography,
      true, 'CAD', 1, 0, 'America/Edmonton'
    )
  ON CONFLICT (id) DO UPDATE
    SET owner_id = EXCLUDED.owner_id,
        active = true,
        timezone = EXCLUDED.timezone;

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
    pricing_rules, max_guests, max_pets, driveway_type, max_rig_length,
    electricity_amps, min_stay_nights
  ) VALUES
    (v_site_from, v_park, 'MV-FROM', v_rv_type, 40, '{}'::jsonb, 6, 2, 'BACK_IN', 40, ARRAY[30, 50]::smallint[], 1),
    (v_site_keep, v_park, 'MV-KEEP', v_rv_type, 55, '{}'::jsonb, 6, 2, 'BACK_IN', 40, ARRAY[30, 50]::smallint[], 1),
    (v_site_warn, v_park, 'MV-WARN', v_tent_type, 30, '{}'::jsonb, 2, 2, 'BACK_IN', 25, ARRAY[15]::smallint[], 1),
    (v_site_busy, v_park, 'MV-BUSY', v_rv_type, 40, '{}'::jsonb, 6, 2, 'BACK_IN', 40, ARRAY[30, 50]::smallint[], 1),
    (v_site_min, v_park, 'MV-MIN', v_rv_type, 40, '{}'::jsonb, 6, 2, 'BACK_IN', 40, ARRAY[30, 50]::smallint[], 5),
    (v_site_pets, v_park, 'MV-PETS', v_rv_type, 40, '{}'::jsonb, 6, 0, 'BACK_IN', 40, ARRAY[30, 50]::smallint[], 1),
    (v_site_block, v_park, 'MV-BLOCK', v_rv_type, 40, '{}'::jsonb, 6, 2, 'BACK_IN', 40, ARRAY[30, 50]::smallint[], 1),
    (v_other_site, v_other_park, 'MV-OTHER', v_rv_type, 40, '{}'::jsonb, 6, 2, 'BACK_IN', 40, ARRAY[30]::smallint[], 1),
    (v_site_hold, v_park, 'MV-HOLD', v_rv_type, 40, '{}'::jsonb, 6, 2, 'BACK_IN', 40, ARRAY[30, 50]::smallint[], 1),
    (v_site_expired, v_park, 'MV-EXP', v_rv_type, 40, '{}'::jsonb, 6, 2, 'BACK_IN', 40, ARRAY[30, 50]::smallint[], 1),
    (v_site_target, v_park, 'MV-TGT', v_rv_type, 40, '{}'::jsonb, 6, 2, 'BACK_IN', 40, ARRAY[30, 50]::smallint[], 1)
  ON CONFLICT (id) DO UPDATE
    SET campground_id = EXCLUDED.campground_id,
        site_type_id = EXCLUDED.site_type_id,
        price_per_night_base = EXCLUDED.price_per_night_base,
        max_guests = EXCLUDED.max_guests,
        max_pets = EXCLUDED.max_pets,
        max_rig_length = EXCLUDED.max_rig_length,
        electricity_amps = EXCLUDED.electricity_amps,
        min_stay_nights = EXCLUDED.min_stay_nights;

  owner_jwt := json_build_object('sub', v_owner::text, 'role', 'authenticated')::text;
  other_owner_jwt := json_build_object('sub', v_other_owner::text, 'role', 'authenticated')::text;
  guest_jwt := json_build_object('sub', v_guest::text, 'role', 'authenticated')::text;
  admin_jwt := json_build_object('sub', v_admin::text, 'role', 'authenticated')::text;

  v_in := (timezone('utc', now()))::date + 21;
  v_out := v_in + 2;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT c.id INTO v_booking
  FROM public.create_booking(v_site_from, v_in, v_out, NULL, 4) AS c;
  IF v_booking IS NULL THEN
    RAISE EXCEPTION 'create_booking for move smoke returned no row';
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.bookings
  SET status_id = v_confirmed_id,
      hold_expires_at = NULL,
      pet_count = 1,
      confirmation_email_sent_at = clock_timestamp(),
      updated_at = clock_timestamp()
  WHERE id = v_booking;
  SELECT confirmation_email_sent_at INTO v_email_sent
  FROM public.bookings WHERE id = v_booking;

  -- Guest cannot list or move.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  BEGIN
    PERFORM * FROM public.list_booking_site_move_candidates(v_booking);
    RAISE EXCEPTION 'guest must not list move candidates';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;
  BEGIN
    PERFORM * FROM public.move_booking_site(v_booking, v_site_keep, true, NULL);
    RAISE EXCEPTION 'guest must not move a booking';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;

  -- Other park owner cannot move this booking.
  PERFORM set_config('request.jwt.claims', other_owner_jwt, true);
  BEGIN
    PERFORM * FROM public.move_booking_site(v_booking, v_site_keep, true, NULL);
    RAISE EXCEPTION 'other owner must not move a booking';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;

  -- Owner sees candidates; busy/min-stay/pet/block/other-park sites stay out.
  PERFORM set_config('request.jwt.claims', owner_jwt, true);

  SELECT c.id INTO v_busy_booking
  FROM public.create_booking(v_site_busy, v_in, v_out, NULL, 2) AS c;
  -- create_booking uses auth.uid(); owner booking their own park is allowed
  -- only if the RPC does not refuse owners. If it fails, insert as postgres.
  IF v_busy_booking IS NULL THEN
    RAISE EXCEPTION 'busy site hold was not created';
  END IF;

  EXECUTE 'RESET ROLE';
  INSERT INTO public.site_availability_blocks (site_id, starts_on, ends_on)
  VALUES (v_site_block, v_in, v_out);

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);

  SELECT count(*) INTO v_n
  FROM public.list_booking_site_move_candidates(v_booking) AS c
  WHERE c.site_id IN (v_site_busy, v_site_min, v_site_pets, v_site_block, v_other_site, v_site_from);
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'hard-blocked or current sites must not be candidates, got %', v_n;
  END IF;

  SELECT c.warnings, c.quoted_price
    INTO v_warnings, v_quoted
  FROM public.list_booking_site_move_candidates(v_booking) AS c
  WHERE c.site_id = v_site_warn;
  IF v_warnings IS NULL THEN
    RAISE EXCEPTION 'warning site missing from candidates';
  END IF;
  IF v_quoted IS DISTINCT FROM 60.00 THEN
    RAISE EXCEPTION 'warning site quote want 60.00, got %', v_quoted;
  END IF;
  IF NOT (v_warnings @> '[{"code":"rig_length"}]'::jsonb
          AND v_warnings @> '[{"code":"amps"}]'::jsonb
          AND v_warnings @> '[{"code":"site_type"}]'::jsonb
          AND v_warnings @> '[{"code":"party_size"}]'::jsonb) THEN
    RAISE EXCEPTION 'warning site missing expected warnings: %', v_warnings;
  END IF;

  SELECT c.warnings INTO v_warnings
  FROM public.list_booking_site_move_candidates(v_booking) AS c
  WHERE c.site_id = v_site_keep;
  IF v_warnings IS NULL OR v_warnings <> '[]'::jsonb THEN
    RAISE EXCEPTION 'compatible site should have no warnings, got %', v_warnings;
  END IF;

  -- Compatibility warnings do not block the move. Keep original price.
  SELECT m.move_id, m.site_id, m.total_price, m.price_kept
    INTO v_move_id, v_site, v_total, v_kept
  FROM public.move_booking_site(v_booking, v_site_warn, true, '  dryer outlet  ') AS m;
  IF v_site IS DISTINCT FROM v_site_warn OR v_kept IS NOT TRUE OR v_total IS DISTINCT FROM 80.00 THEN
    RAISE EXCEPTION 'keep-price override move failed site=% total=% kept=%', v_site, v_total, v_kept;
  END IF;

  EXECUTE 'RESET ROLE';
  SELECT site_id, status_id, total_price, confirmation_email_sent_at
    INTO v_from_after, v_status, v_total, v_email_sent
  FROM public.bookings WHERE id = v_booking;
  IF v_from_after IS DISTINCT FROM v_site_warn OR v_status IS DISTINCT FROM v_confirmed_id THEN
    RAISE EXCEPTION 'booking was not moved to the warning site';
  END IF;
  IF v_total IS DISTINCT FROM 80.00 THEN
    RAISE EXCEPTION 'keep-price must leave total 80.00, got %', v_total;
  END IF;
  IF v_email_sent IS NULL THEN
    RAISE EXCEPTION 'move must not clear confirmation_email_sent_at';
  END IF;

  SELECT count(*) INTO v_n
  FROM public.booking_site_moves
  WHERE id = v_move_id
    AND booking_id = v_booking
    AND from_site_id = v_site_from
    AND to_site_id = v_site_warn
    AND actor_id = v_owner
    AND price_kept
    AND old_total = 80.00
    AND new_total = 80.00
    AND reason = 'dryer outlet';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'audit row missing or incomplete';
  END IF;

  -- Old site is free; new site is occupied.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  PERFORM public.create_booking(v_site_from, v_in, v_out, NULL, 2);
  BEGIN
    PERFORM public.create_booking(v_site_warn, v_in, v_out, NULL, 2);
    RAISE EXCEPTION 'moved-to site must stay occupied';
  EXCEPTION
    WHEN exclusion_violation THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE;
      IF err_state NOT IN ('23P01', 'U0004') THEN
        RAISE;
      END IF;
  END;

  -- Re-quote onto the dearer compatible site. Support admin may move.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', admin_jwt, true);
  SELECT m.total_price, m.price_kept
    INTO v_total, v_kept
  FROM public.move_booking_site(v_booking, v_site_keep, false, NULL) AS m;
  IF v_kept IS NOT FALSE OR v_total IS DISTINCT FROM 110.00 THEN
    RAISE EXCEPTION 're-quote want 110.00, got % kept=%', v_total, v_kept;
  END IF;

  EXECUTE 'RESET ROLE';
  SELECT total_price, price_base_snapshot INTO v_total, v_quoted
  FROM public.bookings WHERE id = v_booking;
  IF v_total IS DISTINCT FROM 110.00 OR v_quoted IS DISTINCT FROM 55.00 THEN
    RAISE EXCEPTION 're-quote snapshots not updated total=% base=%', v_total, v_quoted;
  END IF;
  SELECT count(*) INTO v_n FROM public.booking_site_moves WHERE booking_id = v_booking;
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'want 2 audit rows, got %', v_n;
  END IF;

  -- Occupied target is refused.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  BEGIN
    PERFORM * FROM public.move_booking_site(v_booking, v_site_busy, true, NULL);
    RAISE EXCEPTION 'move onto a live hold must fail';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_detail = PG_EXCEPTION_DETAIL;
      IF err_state = 'P0001' AND SQLERRM LIKE 'move onto a live hold must fail%' THEN
        RAISE;
      END IF;
      IF err_state NOT IN ('U0004', '23P01', '22023') THEN
        RAISE EXCEPTION 'occupied target unexpected % %', err_state, SQLERRM;
      END IF;
  END;

  -- Min stay, pets, other campground refused.
  BEGIN
    PERFORM * FROM public.move_booking_site(v_booking, v_site_min, true, NULL);
    RAISE EXCEPTION 'min stay must refuse the move';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF SQLERRM LIKE 'min stay must refuse the move%' THEN
        RAISE;
      END IF;
      IF err_detail IS DISTINCT FROM 'below_min_stay' THEN
        RAISE EXCEPTION 'min stay want below_min_stay, got % %', err_detail, SQLERRM;
      END IF;
  END;
  BEGIN
    PERFORM * FROM public.move_booking_site(v_booking, v_site_pets, true, NULL);
    RAISE EXCEPTION 'pet cap must refuse the move';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF SQLERRM LIKE 'pet cap must refuse the move%' THEN
        RAISE;
      END IF;
      IF err_detail IS DISTINCT FROM 'over_pet_capacity' THEN
        RAISE EXCEPTION 'pets want over_pet_capacity, got % %', err_detail, SQLERRM;
      END IF;
  END;
  BEGIN
    PERFORM * FROM public.move_booking_site(v_booking, v_other_site, true, NULL);
    RAISE EXCEPTION 'other campground must refuse the move';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF SQLERRM LIKE 'other campground must refuse the move%' THEN
        RAISE;
      END IF;
      IF err_detail IS DISTINCT FROM 'other_campground' THEN
        RAISE EXCEPTION 'other park want other_campground, got % %', err_detail, SQLERRM;
      END IF;
  END;

  -- Inactive park is a hard block.
  EXECUTE 'RESET ROLE';
  UPDATE public.campgrounds SET active = false WHERE id = v_park;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  BEGIN
    PERFORM * FROM public.list_booking_site_move_candidates(v_booking);
    -- List may succeed with zero rows if every site is inactive-park blocked.
    SELECT count(*) INTO v_n FROM public.list_booking_site_move_candidates(v_booking);
    IF v_n <> 0 THEN
      RAISE EXCEPTION 'inactive park must list no candidates, got %', v_n;
    END IF;
  END;
  BEGIN
    PERFORM * FROM public.move_booking_site(v_booking, v_site_from, true, NULL);
    RAISE EXCEPTION 'inactive park must refuse the move';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF SQLERRM LIKE 'inactive park must refuse the move%' THEN
        RAISE;
      END IF;
      IF err_detail IS DISTINCT FROM 'inactive_park' THEN
        RAISE EXCEPTION 'inactive park want inactive_park, got % %', err_detail, SQLERRM;
      END IF;
  END;

  -- Live pending hold can move; status and hold expiry stay put.
  EXECUTE 'RESET ROLE';
  UPDATE public.campgrounds SET active = true WHERE id = v_park;
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT c.id INTO v_hold_booking
  FROM public.create_booking(v_site_hold, v_in + 40, v_in + 42, NULL, 2) AS c;
  IF v_hold_booking IS NULL THEN
    RAISE EXCEPTION 'pending hold for move was not created';
  END IF;
  EXECUTE 'RESET ROLE';
  SELECT hold_expires_at, status_id INTO v_hold_expires, v_hold_status
  FROM public.bookings WHERE id = v_hold_booking;
  IF v_hold_status IS DISTINCT FROM v_pending_id OR v_hold_expires IS NULL THEN
    RAISE EXCEPTION 'created hold is not a live pending hold';
  END IF;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  PERFORM * FROM public.move_booking_site(v_hold_booking, v_site_target, true, NULL);
  EXECUTE 'RESET ROLE';
  SELECT site_id, status_id, hold_expires_at
    INTO v_site, v_hold_status, v_email_sent
  FROM public.bookings WHERE id = v_hold_booking;
  IF v_site IS DISTINCT FROM v_site_target
     OR v_hold_status IS DISTINCT FROM v_pending_id
     OR v_email_sent IS DISTINCT FROM v_hold_expires THEN
    RAISE EXCEPTION 'pending hold move did not keep status and hold expiry';
  END IF;

  -- Expired pending hold cannot move.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT c.id INTO v_expired_hold
  FROM public.create_booking(v_site_expired, v_in + 50, v_in + 52, NULL, 2) AS c;
  EXECUTE 'RESET ROLE';
  UPDATE public.bookings
  SET hold_expires_at = clock_timestamp() - interval '1 minute',
      updated_at = clock_timestamp()
  WHERE id = v_expired_hold;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  BEGIN
    PERFORM * FROM public.move_booking_site(v_expired_hold, v_site_hold, true, NULL);
    RAISE EXCEPTION 'expired hold must not move';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF SQLERRM LIKE 'expired hold must not move%' THEN
        RAISE;
      END IF;
      IF err_detail IS DISTINCT FROM 'not_movable' THEN
        RAISE EXCEPTION 'expired hold want not_movable, got % %', err_detail, SQLERRM;
      END IF;
  END;

  -- Ended stay cannot move.
  EXECUTE 'RESET ROLE';
  INSERT INTO public.bookings (
    site_id, user_id, check_in, check_out, status_id, guest_count, total_price
  ) VALUES (
    v_site_hold,
    v_guest,
    (timezone('America/Vancouver', now()))::date - 4,
    (timezone('America/Vancouver', now()))::date - 1,
    v_confirmed_id,
    2,
    80
  )
  RETURNING id INTO v_ended_booking;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  BEGIN
    PERFORM * FROM public.move_booking_site(v_ended_booking, v_site_expired, true, NULL);
    RAISE EXCEPTION 'ended stay must not move';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF SQLERRM LIKE 'ended stay must not move%' THEN
        RAISE;
      END IF;
      IF err_detail IS DISTINCT FROM 'stay_ended' THEN
        RAISE EXCEPTION 'ended stay want stay_ended, got % %', err_detail, SQLERRM;
      END IF;
  END;

  -- Target site whose only overlap is an expired hold is released by the move.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT c.id INTO v_blocker_hold
  FROM public.create_booking(v_site_expired, v_in + 60, v_in + 62, NULL, 2) AS c;
  EXECUTE 'RESET ROLE';
  UPDATE public.bookings
  SET hold_expires_at = clock_timestamp() - interval '1 minute',
      updated_at = clock_timestamp()
  WHERE id = v_blocker_hold;
  -- Move the live hold from v_site_target onto the expired-hold site.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT c.id INTO v_hold_booking
  FROM public.create_booking(v_site_target, v_in + 60, v_in + 62, NULL, 2) AS c;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  PERFORM * FROM public.move_booking_site(v_hold_booking, v_site_expired, true, NULL);
  EXECUTE 'RESET ROLE';
  SELECT status_id INTO v_hold_status FROM public.bookings WHERE id = v_blocker_hold;
  IF v_hold_status IS DISTINCT FROM v_cancelled_id THEN
    RAISE EXCEPTION 'expired overlapping hold was not cancelled, status=%', v_hold_status;
  END IF;
  SELECT site_id INTO v_site FROM public.bookings WHERE id = v_hold_booking;
  IF v_site IS DISTINCT FROM v_site_expired THEN
    RAISE EXCEPTION 'move onto expired-hold site failed';
  END IF;

  -- Cancelled booking cannot move.
  EXECUTE 'RESET ROLE';
  UPDATE public.bookings
  SET status_id = v_cancelled_id, updated_at = clock_timestamp()
  WHERE id = v_booking;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  BEGIN
    PERFORM * FROM public.move_booking_site(v_booking, v_site_from, true, NULL);
    RAISE EXCEPTION 'cancelled booking must not move';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF SQLERRM LIKE 'cancelled booking must not move%' THEN
        RAISE;
      END IF;
      IF err_detail IS DISTINCT FROM 'not_movable' THEN
        RAISE EXCEPTION 'cancelled want not_movable, got % %', err_detail, SQLERRM;
      END IF;
  END;

  -- History RPC is park-ops only and returns the audit rows.
  SELECT count(*) INTO v_n
  FROM public.list_campground_booking_site_moves(v_park);
  IF v_n < 4 THEN
    RAISE EXCEPTION 'history want at least 4 rows, got %', v_n;
  END IF;

  RAISE NOTICE 'ok booking site move smoke';
END
$smoke$;

ROLLBACK;

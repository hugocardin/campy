-- Seasonal camping SQL smoke (#193 slice 1).
--
-- RLS, mutual exclusion between seasonal and nightly stays, and returning-guest
-- rollover / confirm / release / deadline release.
-- Seeds rows inside one transaction, then ROLLBACKs.
--
-- Run via: npm run test:sql-smoke
-- Do not run against the shared/live Supabase project.

BEGIN;

DO $smoke$
DECLARE
  v_owner uuid := 'a1930001-0000-4000-8000-000000000001';
  v_other uuid := 'a1930001-0000-4000-8000-000000000002';
  v_guest uuid := 'a1930001-0000-4000-8000-000000000003';
  v_park uuid := 'a1930001-0000-4000-8000-000000000010';
  v_other_park uuid := 'a1930001-0000-4000-8000-000000000011';
  v_site_both uuid := 'a1930001-0000-4000-8000-000000000021';
  v_site_seasonal uuid := 'a1930001-0000-4000-8000-000000000022';
  v_site_nightly uuid := 'a1930001-0000-4000-8000-000000000023';
  v_prior uuid := 'a1930001-0000-4000-8000-000000000031';
  v_target uuid := 'a1930001-0000-4000-8000-000000000032';
  v_prior_booking uuid := 'a1930001-0000-4000-8000-000000000041';

  v_owner_role integer;
  v_user_role integer;
  v_site_type integer;
  v_confirmed integer;
  v_renewal integer;
  v_cancelled integer;

  owner_jwt text;
  other_jwt text;
  guest_jwt text;

  v_hold uuid;
  v_outcome text;
  v_status text;
  v_count integer;
  v_free boolean;
  v_preview jsonb;
  v_revenue numeric;
  v_short uuid := 'a1930001-0000-4000-8000-000000000033';
  err_state text;
  err_detail text;
BEGIN
  SELECT id INTO v_owner_role FROM public.user_roles WHERE code = 'owner';
  SELECT id INTO v_user_role FROM public.user_roles WHERE code = 'user';
  SELECT id INTO v_site_type FROM public.site_types WHERE code = 'RV' LIMIT 1;
  SELECT id INTO v_confirmed FROM public.booking_statuses WHERE name = 'confirmed';
  SELECT id INTO v_renewal FROM public.booking_statuses WHERE name = 'renewal_hold';
  SELECT id INTO v_cancelled FROM public.booking_statuses WHERE name = 'cancelled';

  IF v_owner_role IS NULL OR v_user_role IS NULL OR v_site_type IS NULL
     OR v_confirmed IS NULL OR v_renewal IS NULL OR v_cancelled IS NULL THEN
    RAISE EXCEPTION 'seasonal smoke missing lookup rows';
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO auth.users (id, email) VALUES
    (v_owner, 'seasonal-smoke-owner@example.com'),
    (v_other, 'seasonal-smoke-other@example.com'),
    (v_guest, 'seasonal-smoke-guest@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_owner, v_owner_role, 'Seasonal Smoke Owner', 'seasonal-smoke-owner@example.com'),
    (v_other, v_owner_role, 'Seasonal Smoke Other', 'seasonal-smoke-other@example.com'),
    (v_guest, v_user_role, 'Seasonal Smoke Guest', 'seasonal-smoke-guest@example.com')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id, deleted_at = NULL;

  INSERT INTO public.campgrounds (
    id, owner_id, name, city, province, country, location, active,
    currency, commission_type_id, commission_value, timezone
  ) VALUES
    (
      v_park, v_owner, 'Seasonal Smoke Park', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.16, 49.71), 4326)::public.geography,
      true, 'CAD', 1, 0, 'America/Vancouver'
    ),
    (
      v_other_park, v_other, 'Seasonal Smoke Other Park', 'Banff', 'AB', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-115.57, 51.18), 4326)::public.geography,
      true, 'CAD', 1, 0, 'America/Edmonton'
    );

  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, stay_mode
  ) VALUES
    (v_site_both, v_park, 'SEA-BOTH', v_site_type, 40, '{}'::jsonb, 4, 'BACK_IN', 40, 'both'),
    (v_site_seasonal, v_park, 'SEA-ONLY', v_site_type, 40, '{}'::jsonb, 4, 'BACK_IN', 40, 'seasonal'),
    (v_site_nightly, v_park, 'SEA-NIGHT', v_site_type, 40, '{}'::jsonb, 4, 'BACK_IN', 40, 'nightly');

  owner_jwt := json_build_object('sub', v_owner::text, 'role', 'authenticated')::text;
  other_jwt := json_build_object('sub', v_other::text, 'role', 'authenticated')::text;
  guest_jwt := json_build_object('sub', v_guest::text, 'role', 'authenticated')::text;

  -- Park-ops seasonal RPCs: anon EXECUTE revoked; authenticated and
  -- service_role keep EXECUTE so owners can still confirm, release,
  -- roll over, and list the roster (#198).
  IF has_function_privilege('anon', 'public.confirm_seasonal_renewal(uuid)', 'execute')
     OR has_function_privilege('anon', 'public.release_seasonal_renewal(uuid)', 'execute')
     OR has_function_privilege('anon', 'public.rollover_seasonal_renewals(uuid,uuid)', 'execute')
     OR has_function_privilege('anon', 'public.list_seasonal_roster(uuid)', 'execute') THEN
    RAISE EXCEPTION 'anon must not EXECUTE seasonal park-ops RPCs';
  END IF;
  IF NOT has_function_privilege(
       'authenticated', 'public.confirm_seasonal_renewal(uuid)', 'execute'
     )
     OR NOT has_function_privilege(
       'authenticated', 'public.release_seasonal_renewal(uuid)', 'execute'
     )
     OR NOT has_function_privilege(
       'authenticated', 'public.rollover_seasonal_renewals(uuid,uuid)', 'execute'
     )
     OR NOT has_function_privilege(
       'authenticated', 'public.list_seasonal_roster(uuid)', 'execute'
     ) THEN
    RAISE EXCEPTION 'authenticated must keep EXECUTE on seasonal park-ops RPCs';
  END IF;
  IF NOT has_function_privilege(
       'service_role', 'public.confirm_seasonal_renewal(uuid)', 'execute'
     )
     OR NOT has_function_privilege(
       'service_role', 'public.release_seasonal_renewal(uuid)', 'execute'
     )
     OR NOT has_function_privilege(
       'service_role', 'public.rollover_seasonal_renewals(uuid,uuid)', 'execute'
     )
     OR NOT has_function_privilege(
       'service_role', 'public.list_seasonal_roster(uuid)', 'execute'
     ) THEN
    RAISE EXCEPTION 'service_role must keep EXECUTE on seasonal park-ops RPCs';
  END IF;

  -- Owner can create non-overlapping seasons and a site-type season total.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);

  INSERT INTO public.campground_seasons (
    id, campground_id, name, start_date, end_date, renewal_deadline, active
  ) VALUES
    (v_prior, v_park, 'Summer 2026', '2026-05-01', '2026-09-30', NULL, true),
    (v_target, v_park, 'Summer 2027', '2027-05-01', '2027-09-30', '2027-03-15', true);

  INSERT INTO public.campground_season_site_type_rates (season_id, site_type_id, amount)
  VALUES (v_prior, v_site_type, 2400), (v_target, v_site_type, 2600);

  BEGIN
    INSERT INTO public.campground_seasons (
      campground_id, name, start_date, end_date, active
    ) VALUES (v_park, 'Overlap 2027', '2027-09-01', '2027-10-15', true);
    RAISE EXCEPTION 'overlapping active seasons must be rejected';
  EXCEPTION
    WHEN exclusion_violation THEN
      NULL;
  END;

  -- Other owner and guest cannot read or write this park's seasons.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', other_jwt, true);
  SELECT count(*) INTO v_count FROM public.campground_seasons WHERE campground_id = v_park;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'other owner must not read seasonal rows, got %', v_count;
  END IF;
  BEGIN
    INSERT INTO public.campground_seasons (
      campground_id, name, start_date, end_date, active
    ) VALUES (v_park, 'Stolen', '2028-05-01', '2028-09-30', true);
    RAISE EXCEPTION 'other owner must not insert a season';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT count(*) INTO v_count FROM public.campground_seasons WHERE campground_id = v_park;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'guest must not read seasonal rows, got %', v_count;
  END IF;
  BEGIN
    INSERT INTO public.booking_payment_schedules (booking_id, due_date, amount)
    VALUES (v_prior_booking, '2027-01-01', 100);
    RAISE EXCEPTION 'guest must not insert payment schedule rows';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN foreign_key_violation THEN
      RAISE EXCEPTION 'payment schedule insert reached the table';
  END;

  -- Prior confirmed seasonal stay on the both-site, same guest and site.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id,
    stay_type, season_id, guest_count
  ) VALUES (
    v_prior_booking, v_guest, v_site_both, '2026-05-01', '2026-10-01', 2400,
    v_confirmed, 'seasonal', v_prior, 2
  );

  -- Seasonal-only site rejects a nightly booking.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  BEGIN
    PERFORM public.create_booking(v_site_seasonal, '2027-06-01', '2027-06-03', NULL, 2);
    RAISE EXCEPTION 'seasonal-only site must reject nightly booking';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE;
      IF err_state IS DISTINCT FROM '22023' THEN
        RAISE EXCEPTION 'seasonal-only nightly want 22023, got %', err_state;
      END IF;
  END;

  -- A both-site with no seasonal hold can still take a nightly stay outside rollover.
  SELECT search_private.site_stay_is_free(v_site_both, '2027-06-01', '2027-06-03')
    INTO v_free;
  IF v_free IS NOT TRUE THEN
    RAISE EXCEPTION 'both-site should be free before a seasonal hold';
  END IF;

  -- Rollover keeps the guest on the same site from the most recent prior season.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  SELECT r.renewal_booking_id, r.outcome
    INTO v_hold, v_outcome
  FROM public.rollover_seasonal_renewals(v_park, v_target) AS r
  WHERE r.site_id = v_site_both;
  IF v_outcome IS DISTINCT FROM 'held' OR v_hold IS NULL THEN
    RAISE EXCEPTION 'rollover want held, got %', v_outcome;
  END IF;

  EXECUTE 'RESET ROLE';
  SELECT bs.name INTO v_status
  FROM public.bookings AS b
  JOIN public.booking_statuses AS bs ON bs.id = b.status_id
  WHERE b.id = v_hold;
  IF v_status IS DISTINCT FROM 'renewal_hold' THEN
    RAISE EXCEPTION 'rollover status want renewal_hold, got %', v_status;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.bookings
    WHERE id = v_hold AND (hold_expires_at IS NOT NULL OR user_id <> v_guest OR site_id <> v_site_both)
  ) THEN
    RAISE EXCEPTION 'renewal hold must stay on the same guest and site without a 30-minute expiry';
  END IF;
  IF EXISTS (SELECT 1 FROM public.booking_payment_schedules) THEN
    RAISE EXCEPTION 'slice 1 must not create payment schedule rows';
  END IF;

  -- Live renewal hold blocks nightly availability and booking across the season.
  SELECT search_private.site_stay_is_free(v_site_both, '2027-06-01', '2027-06-03')
    INTO v_free;
  IF v_free IS NOT FALSE THEN
    RAISE EXCEPTION 'renewal hold must block nightly availability';
  END IF;

  SELECT search_private.site_stay_is_free(v_site_both, '2027-09-30', '2027-10-01')
    INTO v_free;
  IF v_free IS NOT FALSE THEN
    RAISE EXCEPTION 'inclusive season end day must stay blocked';
  END IF;

  SELECT search_private.site_stay_is_free(v_site_seasonal, '2027-06-01', '2027-06-03')
    INTO v_free;
  IF v_free IS NOT FALSE THEN
    RAISE EXCEPTION 'seasonal-only site must not be nightly-free';
  END IF;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  BEGIN
    PERFORM public.create_booking(v_site_both, '2027-06-01', '2027-06-03', NULL, 2);
    RAISE EXCEPTION 'renewal hold must block nightly create_booking';
  EXCEPTION
    WHEN exclusion_violation THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE;
      IF err_state IS DISTINCT FROM '23P01' THEN
        RAISE EXCEPTION 'nightly overlap want exclusion, got %', err_state;
      END IF;
  END;

  -- Bulk availability preview must report the live renewal hold, matching apply.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  SELECT public.preview_bulk_site_availability_blocks(
    v_park,
    jsonb_build_array(
      jsonb_build_object(
        'op', 'create',
        'site_id', v_site_both,
        'starts_on', '2027-06-01',
        'ends_on', '2027-06-03'
      )
    )
  ) INTO v_preview;
  IF coalesce((v_preview->>'ok')::boolean, true) IS NOT FALSE
     OR NOT EXISTS (
       SELECT 1
       FROM jsonb_array_elements(v_preview->'conflicts') AS c
       WHERE c->>'kind' = 'booking'
         AND c->>'status' = 'renewal_hold'
         AND (c->>'booking_id')::uuid = v_hold
     ) THEN
    RAISE EXCEPTION 'bulk preview must conflict with the live renewal hold, got %', v_preview;
  END IF;

  -- A nightly stay cannot be moved onto a live renewal hold or a seasonal-only site.
  -- A confirmed seasonal stay is not movable. Clear these fixtures afterwards so
  -- later checks still see the original site occupancy.
  EXECUTE 'RESET ROLE';
  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id,
    stay_type, guest_count
  ) VALUES (
    'a1930001-0000-4000-8000-000000000051', v_guest, v_site_nightly,
    '2027-06-01', '2027-06-03', 80, v_confirmed, 'nightly', 2
  );

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  BEGIN
    PERFORM public.move_booking_site(
      'a1930001-0000-4000-8000-000000000051',
      v_site_both,
      true,
      NULL
    );
    RAISE EXCEPTION 'move onto a live renewal hold must be refused';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF err_detail IS DISTINCT FROM 'unavailable' THEN
        RAISE EXCEPTION 'renewal-hold move want unavailable, got %', err_detail;
      END IF;
  END;
  BEGIN
    PERFORM public.move_booking_site(
      'a1930001-0000-4000-8000-000000000051',
      v_site_seasonal,
      true,
      NULL
    );
    RAISE EXCEPTION 'move onto a seasonal-only site must be refused';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF err_detail IS DISTINCT FROM 'unavailable' THEN
        RAISE EXCEPTION 'seasonal-only move want unavailable, got %', err_detail;
      END IF;
  END;
  IF EXISTS (
    SELECT 1
    FROM public.list_booking_site_move_candidates(
      'a1930001-0000-4000-8000-000000000051'
    ) AS c
    WHERE c.site_id IN (v_site_both, v_site_seasonal)
  ) THEN
    RAISE EXCEPTION 'move candidates must hide the renewal hold and the seasonal-only site';
  END IF;

  EXECUTE 'RESET ROLE';
  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id,
    stay_type, season_id, guest_count
  ) VALUES (
    'a1930001-0000-4000-8000-000000000052', v_guest, v_site_seasonal,
    '2027-05-01', '2027-10-01', 2600, v_confirmed, 'seasonal', v_target, 2
  );

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  IF NOT EXISTS (
    SELECT 1
    FROM public.list_campground_bookings_for_ops(v_park) AS ops
    WHERE ops.id = 'a1930001-0000-4000-8000-000000000052'
      AND ops.stay_type = 'seasonal'
  ) THEN
    RAISE EXCEPTION 'ops booking list must return the seasonal stay type';
  END IF;
  BEGIN
    PERFORM public.move_booking_site(
      'a1930001-0000-4000-8000-000000000052',
      v_site_nightly,
      true,
      NULL
    );
    RAISE EXCEPTION 'seasonal stay must not be movable';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_detail = PG_EXCEPTION_DETAIL;
      IF err_detail IS DISTINCT FROM 'not_movable' THEN
        RAISE EXCEPTION 'seasonal move want not_movable, got %', err_detail;
      END IF;
  END;

  EXECUTE 'RESET ROLE';
  UPDATE public.bookings
  SET status_id = v_cancelled
  WHERE id IN (
    'a1930001-0000-4000-8000-000000000051',
    'a1930001-0000-4000-8000-000000000052'
  );

  -- Switching the site back to nightly must not block releasing the hold.
  UPDATE public.sites SET stay_mode = 'nightly' WHERE id = v_site_both;
  PERFORM public.release_seasonal_renewal(v_hold);
  UPDATE public.sites SET stay_mode = 'both' WHERE id = v_site_both;

  EXECUTE 'RESET ROLE';
  SELECT bs.name INTO v_status
  FROM public.bookings AS b
  JOIN public.booking_statuses AS bs ON bs.id = b.status_id
  WHERE b.id = v_hold;
  IF v_status IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION 'release after nightly switch want cancelled, got %', v_status;
  END IF;

  -- Re-hold so the later guest-confirm and owner-release checks still apply.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  SELECT r.renewal_booking_id, r.outcome
    INTO v_hold, v_outcome
  FROM public.rollover_seasonal_renewals(v_park, v_target) AS r
  WHERE r.site_id = v_site_both;
  IF v_outcome IS DISTINCT FROM 'held' OR v_hold IS NULL THEN
    RAISE EXCEPTION 're-rollover after nightly switch want held, got %', v_outcome;
  END IF;

  -- Checkout on the day after the inclusive end is outside the season window.
  SELECT search_private.site_stay_is_free(v_site_both, '2027-10-01', '2027-10-03')
    INTO v_free;
  IF v_free IS NOT TRUE THEN
    RAISE EXCEPTION 'night after inclusive season end must stay bookable';
  END IF;

  -- Guest cannot confirm; owner can release, which frees the site.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  BEGIN
    PERFORM public.confirm_seasonal_renewal(v_hold);
    RAISE EXCEPTION 'guest must not confirm a renewal hold';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'guest confirm want 42501, got %', err_state;
      END IF;
  END;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  PERFORM public.release_seasonal_renewal(v_hold);

  EXECUTE 'RESET ROLE';
  SELECT bs.name INTO v_status
  FROM public.bookings AS b
  JOIN public.booking_statuses AS bs ON bs.id = b.status_id
  WHERE b.id = v_hold;
  IF v_status IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION 'release want cancelled, got %', v_status;
  END IF;

  SELECT search_private.site_stay_is_free(v_site_both, '2027-06-01', '2027-06-03')
    INTO v_free;
  IF v_free IS NOT TRUE THEN
    RAISE EXCEPTION 'released hold must free nightly dates';
  END IF;

  -- A different guest on the same site is a conflict, not already_held.
  EXECUTE 'RESET ROLE';
  INSERT INTO auth.users (id, email)
  VALUES ('a1930001-0000-4000-8000-000000000004', 'seasonal-smoke-guest2@example.com')
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.profiles (id, role_id, full_name, email)
  VALUES (
    'a1930001-0000-4000-8000-000000000004',
    v_user_role,
    'Seasonal Smoke Guest Two',
    'seasonal-smoke-guest2@example.com'
  )
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id, deleted_at = NULL;
  INSERT INTO public.bookings (
    user_id, site_id, check_in, check_out, total_price, status_id,
    stay_type, season_id, guest_count
  ) VALUES (
    'a1930001-0000-4000-8000-000000000004',
    v_site_both, '2027-05-01', '2027-10-01', 2600,
    v_confirmed, 'seasonal', v_target, 1
  );

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  SELECT r.outcome INTO v_outcome
  FROM public.rollover_seasonal_renewals(v_park, v_target) AS r
  WHERE r.site_id = v_site_both;
  IF v_outcome IS DISTINCT FROM 'conflict' THEN
    RAISE EXCEPTION 'other guest on the site want conflict, got %', v_outcome;
  END IF;

  EXECUTE 'RESET ROLE';
  UPDATE public.bookings
  SET status_id = v_cancelled
  WHERE site_id = v_site_both
    AND user_id = 'a1930001-0000-4000-8000-000000000004'
    AND season_id = v_target;

  -- Roll over again, then confirm.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  SELECT r.renewal_booking_id, r.outcome
    INTO v_hold, v_outcome
  FROM public.rollover_seasonal_renewals(v_park, v_target) AS r
  WHERE r.site_id = v_site_both;
  IF v_outcome IS DISTINCT FROM 'held' THEN
    RAISE EXCEPTION 'second rollover want held, got %', v_outcome;
  END IF;
  SELECT r.outcome INTO v_outcome
  FROM public.rollover_seasonal_renewals(v_park, v_target) AS r
  WHERE r.site_id = v_site_both;
  IF v_outcome IS DISTINCT FROM 'already_held' THEN
    RAISE EXCEPTION 'same guest rollover want already_held, got %', v_outcome;
  END IF;
  PERFORM public.confirm_seasonal_renewal(v_hold);

  EXECUTE 'RESET ROLE';
  SELECT bs.name INTO v_status
  FROM public.bookings AS b
  JOIN public.booking_statuses AS bs ON bs.id = b.status_id
  WHERE b.id = v_hold;
  IF v_status IS DISTINCT FROM 'confirmed' THEN
    RAISE EXCEPTION 'confirm want confirmed, got %', v_status;
  END IF;

  -- Overlapping nightly booking blocks a seasonal stay on another both/seasonal site.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  PERFORM public.create_booking(v_site_nightly, '2027-07-01', '2027-07-04', NULL, 2);

  EXECUTE 'RESET ROLE';
  BEGIN
    UPDATE public.bookings
    SET status_id = v_renewal
    WHERE site_id = v_site_nightly
      AND stay_type = 'nightly'
      AND check_in = '2027-07-01';
    RAISE EXCEPTION 'nightly booking must not enter renewal_hold';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE;
      IF err_state IS DISTINCT FROM '22023' THEN
        RAISE EXCEPTION 'nightly renewal_hold want 22023, got %', err_state;
      END IF;
  END;
  UPDATE public.sites SET stay_mode = 'both' WHERE id = v_site_nightly;
  BEGIN
    INSERT INTO public.bookings (
      user_id, site_id, check_in, check_out, total_price, status_id,
      stay_type, season_id, guest_count
    ) VALUES (
      v_guest, v_site_nightly, '2027-05-01', '2027-10-01', 2600,
      v_confirmed, 'seasonal', v_target, 2
    );
    RAISE EXCEPTION 'overlapping nightly booking must block seasonal stay';
  EXCEPTION
    WHEN exclusion_violation THEN
      NULL;
  END;

  -- A season of 90 nights or fewer must prorate the season total, not nightly rates.
  EXECUTE 'RESET ROLE';
  -- Weekend pricing makes a nightly proration differ from a linear season share.
  UPDATE public.sites
  SET pricing_rules = '{"weekend":{"amount":200}}'::jsonb
  WHERE id = v_site_seasonal;
  INSERT INTO public.campground_seasons (
    id, campground_id, name, start_date, end_date, renewal_deadline, active
  ) VALUES (
    v_short, v_park, 'Shoulder 2028', '2028-06-01', '2028-07-30', NULL, true
  );
  INSERT INTO public.campground_season_site_type_rates (season_id, site_type_id, amount)
  VALUES (v_short, v_site_type, 1200);
  INSERT INTO public.bookings (
    user_id, site_id, check_in, check_out, total_price, status_id,
    stay_type, season_id, guest_count
  ) VALUES (
    v_guest, v_site_seasonal, '2028-06-01', '2028-07-31', 1200,
    v_confirmed, 'seasonal', v_short, 1
  );

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  SELECT o.revenue_confirmed INTO v_revenue
  FROM public.campground_occupancy_by_site(v_park, '2028-06-01', '2028-06-11') AS o
  WHERE o.site_id = v_site_seasonal;
  IF v_revenue IS DISTINCT FROM 200 THEN
    RAISE EXCEPTION 'seasonal partial revenue want 200, got %', v_revenue;
  END IF;

  -- Deadline release: move the deadline to the park-local today and sweep.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.campground_seasons
  SET renewal_deadline = public.campground_local_date(v_park)
  WHERE id = v_target;

  -- Confirmed stay is not a hold; create a fresh hold on the seasonal-only site.
  INSERT INTO public.bookings (
    user_id, site_id, check_in, check_out, total_price, status_id,
    stay_type, season_id, guest_count, hold_expires_at
  ) VALUES (
    v_guest, v_site_seasonal, '2027-05-01', '2027-10-01', 2600,
    v_renewal, 'seasonal', v_target, 1, NULL
  )
  RETURNING id INTO v_hold;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  SELECT count(*) INTO v_count
  FROM public.list_seasonal_roster(v_target) AS r
  WHERE r.booking_id = v_hold;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'roster must hide a renewal hold once the deadline has arrived';
  END IF;
  BEGIN
    PERFORM public.rollover_seasonal_renewals(v_park, v_target);
    RAISE EXCEPTION 'rollover must refuse a passed renewal deadline';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS
        err_state = RETURNED_SQLSTATE,
        err_detail = PG_EXCEPTION_DETAIL;
      IF err_state IS DISTINCT FROM '22023'
         OR err_detail IS DISTINCT FROM 'renewal_deadline_passed' THEN
        RAISE EXCEPTION 'deadline rollover want 22023 renewal_deadline_passed, got % %',
          err_state, err_detail;
      END IF;
  END;

  EXECUTE 'RESET ROLE';
  SELECT public.release_expired_seasonal_renewal_holds(50) INTO v_count;
  IF v_count < 1 THEN
    RAISE EXCEPTION 'deadline sweep released % holds', v_count;
  END IF;
  SELECT bs.name INTO v_status
  FROM public.bookings AS b
  JOIN public.booking_statuses AS bs ON bs.id = b.status_id
  WHERE b.id = v_hold;
  IF v_status IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION 'deadline sweep want cancelled, got %', v_status;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'bookings_season_id_idx'
  ) THEN
    RAISE EXCEPTION 'bookings.season_id must be indexed';
  END IF;

  RAISE NOTICE 'seasonal smoke ok';
END;
$smoke$;

ROLLBACK;

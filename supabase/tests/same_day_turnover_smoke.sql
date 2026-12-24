-- Same-day turnover SQL smoke (#236).
--
-- Default same_day_turnover keeps half-open adjacent stays. Turning it off
-- rejects a new booking, hold, or site move that shares a checkout/arrival day,
-- leaves nights and price unchanged, and does not cancel existing bookings.
-- Concurrent inserts cannot both take the same turnover day. RLS: owner,
-- support admin, and platform admin can change the setting; guests and other
-- owners cannot.
--
-- Sequential checks run in one transaction and ROLLBACK. The concurrent
-- attempt commits disposable rows on a second connection, then deletes them.
--
-- Run via: npm run test:sql-smoke
-- Do not run against the shared/live Supabase project.

BEGIN;

DO $smoke$
DECLARE
  v_owner uuid := 'a2360001-0000-4000-8000-000000000001';
  v_other_owner uuid := 'a2360001-0000-4000-8000-000000000002';
  v_guest uuid := 'a2360001-0000-4000-8000-000000000003';
  v_other_guest uuid := 'a2360001-0000-4000-8000-000000000004';
  v_admin uuid := 'a2360001-0000-4000-8000-000000000005';
  v_platform uuid := 'a2360001-0000-4000-8000-000000000006';
  v_park uuid := 'a2360001-0000-4000-8000-000000000010';
  v_other_park uuid := 'a2360001-0000-4000-8000-000000000011';
  v_site uuid := 'a2360001-0000-4000-8000-000000000021';
  v_site_move uuid := 'a2360001-0000-4000-8000-000000000022';
  v_site_season uuid := 'a2360001-0000-4000-8000-000000000023';
  v_site_from uuid := 'a2360001-0000-4000-8000-000000000024';

  v_owner_role integer;
  v_user_role integer;
  v_admin_role integer;
  v_platform_role integer;
  v_site_type integer;
  v_confirmed integer;
  v_pending integer;

  owner_jwt text;
  other_owner_jwt text;
  guest_jwt text;
  other_guest_jwt text;
  admin_jwt text;
  platform_jwt text;

  v_in date;
  v_out date;
  v_first uuid;
  v_second uuid;
  v_hold uuid;
  v_move_booking uuid;
  v_season uuid;
  v_nights integer;
  v_total numeric;
  v_price numeric;
  v_status integer;
  v_free boolean;
  v_shared boolean;
  v_setting boolean;
  v_n bigint;
  err_state text;
  err_detail text;
BEGIN
  SELECT id INTO v_owner_role FROM public.user_roles WHERE code = 'owner';
  SELECT id INTO v_user_role FROM public.user_roles WHERE code = 'user';
  SELECT id INTO v_admin_role FROM public.user_roles WHERE code = 'admin';
  SELECT id INTO v_platform_role FROM public.user_roles WHERE code = 'platform_admin';
  SELECT id INTO v_site_type FROM public.site_types WHERE code = 'RV' LIMIT 1;
  SELECT id INTO v_confirmed FROM public.booking_statuses WHERE name = 'confirmed';
  SELECT id INTO v_pending FROM public.booking_statuses WHERE name = 'pending';

  IF v_owner_role IS NULL OR v_admin_role IS NULL OR v_platform_role IS NULL THEN
    RAISE EXCEPTION 'user_roles missing for same-day turnover smoke';
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO auth.users (id, email) VALUES
    (v_owner, 'turnover-owner@example.com'),
    (v_other_owner, 'turnover-other-owner@example.com'),
    (v_guest, 'turnover-guest@example.com'),
    (v_other_guest, 'turnover-other-guest@example.com'),
    (v_admin, 'turnover-admin@example.com'),
    (v_platform, 'turnover-platform@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_owner, v_owner_role, 'Turnover Owner', 'turnover-owner@example.com'),
    (v_other_owner, v_owner_role, 'Turnover Other Owner', 'turnover-other-owner@example.com'),
    (v_guest, v_user_role, 'Turnover Guest', 'turnover-guest@example.com'),
    (v_other_guest, v_user_role, 'Turnover Other Guest', 'turnover-other-guest@example.com'),
    (v_admin, v_admin_role, 'Turnover Admin', 'turnover-admin@example.com'),
    (v_platform, v_platform_role, 'Turnover Platform', 'turnover-platform@example.com')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id, deleted_at = NULL;

  INSERT INTO public.campgrounds (
    id, owner_id, name, city, province, country, location, active,
    currency, commission_type_id, commission_value
  ) VALUES
    (
      v_park, v_owner, 'Turnover Smoke Park', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.16, 49.71), 4326)::public.geography,
      true, 'CAD', 1, 0
    ),
    (
      v_other_park, v_other_owner, 'Turnover Other Park', 'Banff', 'AB', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-115.57, 51.18), 4326)::public.geography,
      true, 'CAD', 1, 0
    )
  ON CONFLICT (id) DO UPDATE
    SET owner_id = EXCLUDED.owner_id, active = true;

  SELECT c.same_day_turnover INTO v_setting
  FROM public.campgrounds AS c WHERE c.id = v_park;
  IF v_setting IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'same_day_turnover must default true, got %', v_setting;
  END IF;

  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, stay_mode
  ) VALUES
    (v_site, v_park, 'TO-1', v_site_type, 40, '{}'::jsonb, 4, 'BACK_IN', 40, 'nightly'),
    (v_site_move, v_park, 'TO-2', v_site_type, 40, '{}'::jsonb, 4, 'BACK_IN', 40, 'nightly'),
    (v_site_season, v_park, 'TO-S', v_site_type, 40, '{}'::jsonb, 4, 'BACK_IN', 40, 'both'),
    (v_site_from, v_park, 'TO-3', v_site_type, 40, '{}'::jsonb, 4, 'BACK_IN', 40, 'nightly')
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

  v_in := (timezone('utc', now()))::date + 30;
  v_out := v_in + 2;

  -- Setting on: arrival on another stay's checkout day is allowed.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT c.id, c.nights, c.total_price
    INTO v_first, v_nights, v_total
  FROM public.create_booking(v_site, v_in, v_out, NULL, 2) AS c;
  IF v_first IS NULL OR v_nights IS DISTINCT FROM 2 OR v_total IS DISTINCT FROM 80.00 THEN
    RAISE EXCEPTION 'default turnover stay want 2 nights / 80.00, got % / %', v_nights, v_total;
  END IF;

  EXECUTE 'RESET ROLE';
  UPDATE public.bookings
  SET status_id = v_confirmed, hold_expires_at = NULL, updated_at = clock_timestamp()
  WHERE id = v_first;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', other_guest_jwt, true);
  SELECT c.id INTO v_second
  FROM public.create_booking(v_site, v_out, v_out + 2, NULL, 2) AS c;
  IF v_second IS NULL THEN
    RAISE EXCEPTION 'same-day turnover on must allow arrival on checkout day';
  END IF;
  SELECT search_private.site_stay_is_free(v_site, v_out, v_out + 1) INTO v_free;
  -- The second stay occupies v_out, so a one-night arrival that day is not free.
  -- Check a fresh site window instead: checkout day of the first stay is free
  -- for arrival only before the second booking. Use the move site.
  RAISE NOTICE 'ok default same-day arrival allowed';

  -- Fresh dates on the move site, setting still on.
  EXECUTE 'RESET ROLE';
  SELECT search_private.site_stay_is_free(v_site_move, v_out, v_out + 2) INTO v_free;
  IF v_free IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'empty site must be free';
  END IF;

  INSERT INTO public.bookings (
    user_id, site_id, check_in, check_out, total_price, status_id, guest_count
  ) VALUES (
    v_guest, v_site_move, v_in, v_out, 80, v_confirmed, 2
  );
  SELECT search_private.site_stay_is_free(v_site_move, v_out, v_out + 2) INTO v_free;
  IF v_free IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'turnover on: checkout day must stay free for arrival';
  END IF;
  RAISE NOTICE 'ok search treats checkout day as free when turnover is on';

  -- Turn the setting off. Existing adjacent stays stay put.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  UPDATE public.campgrounds
  SET same_day_turnover = false, updated_at = clock_timestamp()
  WHERE id = v_park;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'owner must update same_day_turnover, rows=%', v_n;
  END IF;

  EXECUTE 'RESET ROLE';
  SELECT count(*) INTO v_n
  FROM public.bookings
  WHERE id IN (v_first, v_second)
    AND status_id = v_confirmed;
  -- v_second is still pending until we confirm; count both live rows.
  SELECT count(*) INTO v_n
  FROM public.bookings
  WHERE site_id = v_site
    AND status_id IN (v_pending, v_confirmed);
  IF v_n IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'turning turnover off must keep existing bookings, got %', v_n;
  END IF;

  SELECT b.nights, b.total_price INTO v_nights, v_total
  FROM public.bookings AS b WHERE b.id = v_first;
  IF v_nights IS DISTINCT FROM 2 OR v_total IS DISTINCT FROM 80.00 THEN
    RAISE EXCEPTION 'turning turnover off changed nights/price: % / %', v_nights, v_total;
  END IF;
  RAISE NOTICE 'ok existing bookings unchanged and price frozen';

  -- New arrival on the checkout day is rejected. Next day is allowed.
  -- Use a site whose only stay ends on v_out and has no following booking.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  BEGIN
    PERFORM public.create_booking(v_site_move, v_out, v_out + 2, NULL, 2);
    RAISE EXCEPTION 'arrival on checkout day must be rejected when turnover is off';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_detail = PG_EXCEPTION_DETAIL;
      IF err_state IS DISTINCT FROM 'U0007' THEN
        RAISE EXCEPTION 'turnover arrival want U0007, got % / %', err_state, err_detail;
      END IF;
  END;

  SELECT c.id, c.nights, c.total_price
    INTO v_hold, v_nights, v_total
  FROM public.create_booking(v_site_move, v_out + 1, v_out + 3, NULL, 2) AS c;
  IF v_hold IS NULL OR v_nights IS DISTINCT FROM 2 OR v_total IS DISTINCT FROM 80.00 THEN
    RAISE EXCEPTION 'arrival the day after checkout must succeed with unchanged price';
  END IF;
  RAISE NOTICE 'ok turnover off rejects checkout-day arrival and keeps price';

  SELECT search_private.site_stay_is_free(v_site_move, v_out, v_out + 1) INTO v_free;
  IF v_free IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'search must treat checkout day as unavailable when turnover is off';
  END IF;
  RAISE NOTICE 'ok search hides checkout-day arrival when turnover is off';

  -- A stay that ends on another booking's check-in day is rejected.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', other_guest_jwt, true);
  BEGIN
    PERFORM public.create_booking(v_site_move, v_in - 2, v_in, NULL, 2);
    RAISE EXCEPTION 'checkout on another arrival day must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE;
      IF err_state IS DISTINCT FROM 'U0007' THEN
        RAISE EXCEPTION 'turnover checkout want U0007, got %', err_state;
      END IF;
  END;
  RAISE NOTICE 'ok stay ending on another check-in day rejected';

  -- Seasonal stay / renewal window that starts on a checkout day is rejected.
  EXECUTE 'RESET ROLE';
  INSERT INTO public.campground_seasons (
    campground_id, name, start_date, end_date, active
  ) VALUES (
    v_park, 'Turnover Season', v_out, v_out + 20, true
  )
  RETURNING id INTO v_season;
  INSERT INTO public.campground_season_site_type_rates (season_id, site_type_id, amount)
  SELECT se.id, v_site_type, 900
  FROM public.campground_seasons AS se
  WHERE se.campground_id = v_park AND se.name = 'Turnover Season';

  INSERT INTO public.bookings (
    user_id, site_id, check_in, check_out, total_price, status_id, guest_count
  ) VALUES (
    v_guest, v_site_season, v_in, v_out, 80, v_confirmed, 2
  );

  SELECT public.seasonal_window_is_free(v_site_season, v_out, v_out + 21)
    INTO v_free;
  IF v_free IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'seasonal window starting on checkout day must be unavailable';
  END IF;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', other_guest_jwt, true);
  BEGIN
    PERFORM public.create_seasonal_booking(v_site_season, v_season, 2);
    RAISE EXCEPTION 'seasonal stay starting on checkout day must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE;
      IF SQLERRM LIKE 'seasonal stay starting on checkout day must be rejected%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM 'U0007' THEN
        RAISE EXCEPTION 'seasonal turnover want U0007, got % / %', err_state, SQLERRM;
      END IF;
  END;
  RAISE NOTICE 'ok seasonal stay rejects shared turnover day';

  -- A hold is a pending booking, so the same trigger rejects it.
  EXECUTE 'RESET ROLE';
  INSERT INTO public.bookings (
    user_id, site_id, check_in, check_out, total_price, status_id,
    guest_count, hold_expires_at
  ) VALUES (
    v_guest, v_site_from, v_in + 60, v_out + 60, 80, v_confirmed, 2, NULL
  );
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', other_guest_jwt, true);
  BEGIN
    PERFORM public.create_booking(v_site_from, v_out + 60, v_out + 62, NULL, 2);
    RAISE EXCEPTION 'hold starting on checkout day must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE;
      IF SQLERRM LIKE 'hold starting on checkout day must be rejected%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM 'U0007' THEN
        RAISE EXCEPTION 'hold turnover want U0007, got %', err_state;
      END IF;
  END;
  RAISE NOTICE 'ok hold rejects shared turnover day';

  -- Site move onto a turnover conflict is rejected.
  -- v_site_move already has a confirmed stay ending on v_out. Drop the later
  -- hold so the move conflict is the shared checkout day, not a night overlap.
  EXECUTE 'RESET ROLE';
  UPDATE public.bookings
  SET status_id = (SELECT id FROM public.booking_statuses WHERE name = 'cancelled'),
      hold_expires_at = NULL
  WHERE id = v_hold;
  INSERT INTO public.bookings (
    user_id, site_id, check_in, check_out, total_price, status_id, guest_count
  ) VALUES (
    v_other_guest, v_site_from, v_out, v_out + 2, 80, v_confirmed, 2
  )
  RETURNING id INTO v_move_booking;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  BEGIN
    PERFORM * FROM public.move_booking_site(v_move_booking, v_site_move, true, 'turnover');
    RAISE EXCEPTION 'move onto a turnover day must fail';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_detail = PG_EXCEPTION_DETAIL;
      IF SQLERRM LIKE 'move onto a turnover day must fail%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM 'U0007' AND err_detail IS DISTINCT FROM 'same_day_turnover' THEN
        RAISE EXCEPTION 'move turnover want U0007, got % / % / %', err_state, err_detail, SQLERRM;
      END IF;
  END;
  RAISE NOTICE 'ok site move rejects shared turnover day';

  -- Existing shared turnover day is reported, and a no-op update still works.
  EXECUTE 'RESET ROLE';
  -- v_site still has the original checkout-day pair from when the setting was on.
  UPDATE public.bookings
  SET status_id = v_confirmed, hold_expires_at = NULL
  WHERE id = v_second;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  SELECT public.campground_has_shared_turnover_day(v_park) INTO v_shared;
  IF v_shared IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'park ops note must detect existing shared turnover day';
  END IF;

  EXECUTE 'RESET ROLE';
  UPDATE public.bookings
  SET updated_at = clock_timestamp()
  WHERE id = v_first;
  RAISE NOTICE 'ok existing shared turnover day stays valid and is reported';

  -- A stay that also overlaps booked nights must not surface as turnover-only.
  EXECUTE 'RESET ROLE';
  INSERT INTO public.bookings (
    user_id, site_id, check_in, check_out, total_price, status_id, guest_count
  ) VALUES (
    v_other_guest, v_site_season, v_out + 2, v_out + 4, 80, v_confirmed, 2
  );
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  BEGIN
    PERFORM public.create_booking(v_site_season, v_out, v_out + 3, NULL, 2);
    RAISE EXCEPTION 'night overlap must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE;
      IF SQLERRM LIKE 'night overlap must be rejected%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM '23P01' THEN
        RAISE EXCEPTION 'night overlap want 23P01, got % / %', err_state, SQLERRM;
      END IF;
  END;
  RAISE NOTICE 'ok booked nights take precedence over turnover-only error';

  -- Reviving an expired hold re-checks the turnover day.
  -- The later stay arrives on the expired hold's checkout day, so the nights
  -- do not overlap and the rejection must be the turnover rule.
  EXECUTE 'RESET ROLE';
  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, stay_mode
  ) VALUES (
    'a2360001-0000-4000-8000-000000000025', v_park, 'TO-4', v_site_type, 40,
    '{}'::jsonb, 4, 'BACK_IN', 40, 'nightly'
  );
  INSERT INTO public.bookings (
    user_id, site_id, check_in, check_out, total_price, status_id, guest_count
  ) VALUES (
    v_other_guest, 'a2360001-0000-4000-8000-000000000025',
    v_in + 10, v_out + 10, 80, v_pending, 2
  )
  RETURNING id INTO v_hold;
  -- Stay-pending updates may leave a past expiry; INSERT rewrites a past value.
  UPDATE public.bookings
  SET hold_expires_at = clock_timestamp() - interval '1 hour'
  WHERE id = v_hold;
  INSERT INTO public.bookings (
    user_id, site_id, check_in, check_out, total_price, status_id, guest_count
  ) VALUES (
    v_guest, 'a2360001-0000-4000-8000-000000000025', v_out + 10, v_out + 12, 80, v_confirmed, 2
  );
  BEGIN
    UPDATE public.bookings
    SET hold_expires_at = clock_timestamp() + interval '1 hour',
        updated_at = clock_timestamp()
    WHERE id = v_hold;
    RAISE EXCEPTION 'reviving an expired hold on a turnover day must fail';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE;
      IF SQLERRM LIKE 'reviving an expired hold on a turnover day must fail%' THEN
        RAISE;
      END IF;
      IF err_state IS DISTINCT FROM 'U0007' THEN
        RAISE EXCEPTION 'expired hold revival want U0007, got % / %', err_state, SQLERRM;
      END IF;
  END;
  RAISE NOTICE 'ok expired hold revival rechecks turnover day';

  -- Helpers are not an anon RPC. Guest search still runs as SECURITY DEFINER.
  IF has_function_privilege('anon', 'public.site_same_day_turnover(uuid)', 'execute')
     OR has_function_privilege('authenticated', 'public.site_same_day_turnover(uuid)', 'execute')
     OR has_function_privilege('anon', 'public.booking_dates_conflict(uuid, date, date, date, date)', 'execute')
     OR has_function_privilege('authenticated', 'public.booking_dates_conflict(uuid, date, date, date, date)', 'execute') THEN
    RAISE EXCEPTION 'anon/authenticated must not EXECUTE turnover helpers';
  END IF;
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  SELECT search_private.site_stay_is_free(v_site_move, v_out + 1, v_out + 2) INTO v_free;
  IF v_free IS NULL THEN
    RAISE EXCEPTION 'anon search must still evaluate site availability';
  END IF;
  RAISE NOTICE 'ok turnover helpers stay off the anon RPC surface';

  -- Past shared turnover days are not reported.
  EXECUTE 'RESET ROLE';
  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length, stay_mode
  ) VALUES (
    'a2360001-0000-4000-8000-000000000026', v_other_park, 'TO-P', v_site_type, 40,
    '{}'::jsonb, 4, 'BACK_IN', 40, 'nightly'
  );
  UPDATE public.campgrounds
  SET same_day_turnover = true
  WHERE id = v_other_park;
  INSERT INTO public.bookings (
    user_id, site_id, check_in, check_out, total_price, status_id, guest_count
  ) VALUES
    (
      v_other_guest, 'a2360001-0000-4000-8000-000000000026',
      public.campground_local_date(v_other_park) - 10,
      public.campground_local_date(v_other_park) - 8,
      80, v_confirmed, 2
    ),
    (
      v_guest, 'a2360001-0000-4000-8000-000000000026',
      public.campground_local_date(v_other_park) - 8,
      public.campground_local_date(v_other_park) - 6,
      80, v_confirmed, 2
    );
  UPDATE public.campgrounds
  SET same_day_turnover = false
  WHERE id = v_other_park;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', other_owner_jwt, true);
  SELECT public.campground_has_shared_turnover_day(v_other_park) INTO v_shared;
  IF v_shared IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'past shared turnover day must not keep the park-ops note';
  END IF;
  RAISE NOTICE 'ok past shared turnover day is not reported';

  -- RLS: other owner and guest cannot change the setting.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', other_owner_jwt, true);
  UPDATE public.campgrounds SET same_day_turnover = true WHERE id = v_park;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'other owner must not change same_day_turnover';
  END IF;

  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  UPDATE public.campgrounds SET same_day_turnover = true WHERE id = v_park;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'guest must not change same_day_turnover';
  END IF;

  PERFORM set_config('request.jwt.claims', admin_jwt, true);
  UPDATE public.campgrounds
  SET same_day_turnover = true, updated_at = clock_timestamp()
  WHERE id = v_park;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'support admin must change same_day_turnover, rows=%', v_n;
  END IF;

  PERFORM set_config('request.jwt.claims', platform_jwt, true);
  UPDATE public.campgrounds
  SET same_day_turnover = false, updated_at = clock_timestamp()
  WHERE id = v_park;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'platform admin must change same_day_turnover, rows=%', v_n;
  END IF;

  EXECUTE 'RESET ROLE';
  SELECT same_day_turnover INTO v_setting FROM public.campgrounds WHERE id = v_park;
  IF v_setting IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'platform admin write did not stick';
  END IF;
  RAISE NOTICE 'ok RLS for same_day_turnover';

  RAISE NOTICE 'same-day turnover smoke sequential checks passed';
END;
$smoke$;

ROLLBACK;

-- Concurrent attempts need committed rows visible to a second session.
-- Setup commits first so the site lock from the seed insert is not held
-- while the two racing sessions run.
CREATE EXTENSION IF NOT EXISTS dblink;

INSERT INTO auth.users (id, email) VALUES
  ('a2360001-0000-4000-8000-000000000001', 'turnover-owner@example.com'),
  ('a2360001-0000-4000-8000-000000000003', 'turnover-guest@example.com'),
  ('a2360001-0000-4000-8000-000000000004', 'turnover-other-guest@example.com')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles (id, role_id, full_name, email)
SELECT v.id, ur.id, v.full_name, v.email
FROM (
  VALUES
    ('a2360001-0000-4000-8000-000000000001'::uuid, 'owner', 'Turnover Owner', 'turnover-owner@example.com'),
    ('a2360001-0000-4000-8000-000000000003'::uuid, 'user', 'Turnover Guest', 'turnover-guest@example.com'),
    ('a2360001-0000-4000-8000-000000000004'::uuid, 'user', 'Turnover Other Guest', 'turnover-other-guest@example.com')
) AS v(id, role_code, full_name, email)
JOIN public.user_roles AS ur ON ur.code = v.role_code
ON CONFLICT (id) DO UPDATE SET role_id = EXCLUDED.role_id, deleted_at = NULL;

INSERT INTO public.campgrounds (
  id, owner_id, name, city, province, country, location, active,
  currency, commission_type_id, commission_value, same_day_turnover
) VALUES (
  'a2360001-0000-4000-8000-000000000010',
  'a2360001-0000-4000-8000-000000000001',
  'Turnover Smoke Park', 'Squamish', 'BC', 'CA',
  public.ST_SetSRID(public.ST_MakePoint(-123.16, 49.71), 4326)::public.geography,
  true, 'CAD', 1, 0, false
)
ON CONFLICT (id) DO UPDATE
  SET same_day_turnover = false, owner_id = EXCLUDED.owner_id, active = true;

INSERT INTO public.sites (
  id, campground_id, name, site_type_id, price_per_night_base,
  pricing_rules, max_guests, driveway_type, max_rig_length
)
SELECT
  'a2360001-0000-4000-8000-000000000031',
  'a2360001-0000-4000-8000-000000000010',
  'TO-C', st.id, 40, '{}'::jsonb, 4, 'BACK_IN', 40
FROM public.site_types AS st
WHERE st.code = 'RV'
LIMIT 1
ON CONFLICT (id) DO UPDATE SET campground_id = EXCLUDED.campground_id;

DO $concurrent$
DECLARE
  v_owner uuid := 'a2360001-0000-4000-8000-000000000001';
  v_guest uuid := 'a2360001-0000-4000-8000-000000000003';
  v_other_guest uuid := 'a2360001-0000-4000-8000-000000000004';
  v_park uuid := 'a2360001-0000-4000-8000-000000000010';
  v_site uuid := 'a2360001-0000-4000-8000-000000000031';
  v_owner_role integer;
  v_user_role integer;
  v_site_type integer;
  v_confirmed integer;
  v_in date;
  v_out date;
  v_conn text;
  v_ok integer := 0;
  v_fail integer := 0;
  v_result text;
  v_n integer;
BEGIN
  SELECT id INTO v_confirmed FROM public.booking_statuses WHERE name = 'confirmed';

  v_in := (timezone('utc', now()))::date + 40;
  v_out := v_in + 2;

  v_conn := format(
    'dbname=%s user=postgres password=postgres host=127.0.0.1 port=5432',
    current_database()
  );

  PERFORM dblink_connect('turnover_a', v_conn);
  PERFORM dblink_connect('turnover_b', v_conn);

  -- Direct inserts exercise the booking trigger, which is the concurrency guard.
  PERFORM dblink_send_query(
    'turnover_a',
    format(
      $q$
      INSERT INTO public.bookings (
        user_id, site_id, check_in, check_out, total_price, status_id, guest_count
      ) VALUES (%L::uuid, %L::uuid, %L::date, %L::date, 80, %s, 2)
      RETURNING id::text
      $q$,
      v_guest, v_site, v_in, v_out, v_confirmed
    )
  );
  PERFORM dblink_send_query(
    'turnover_b',
    format(
      $q$
      INSERT INTO public.bookings (
        user_id, site_id, check_in, check_out, total_price, status_id, guest_count
      ) VALUES (%L::uuid, %L::uuid, %L::date, %L::date, 80, %s, 2)
      RETURNING id::text
      $q$,
      v_other_guest, v_site, v_out, v_out + 2, v_confirmed
    )
  );

  BEGIN
    SELECT t.id INTO v_result FROM dblink_get_result('turnover_a') AS t(id text);
    IF v_result IS NOT NULL THEN
      v_ok := v_ok + 1;
    END IF;
  EXCEPTION
    WHEN OTHERS THEN
      v_fail := v_fail + 1;
  END;
  BEGIN
    PERFORM * FROM dblink_get_result('turnover_a') AS t(id text);
  EXCEPTION
    WHEN OTHERS THEN
      NULL;
  END;

  BEGIN
    SELECT t.id INTO v_result FROM dblink_get_result('turnover_b') AS t(id text);
    IF v_result IS NOT NULL THEN
      v_ok := v_ok + 1;
    END IF;
  EXCEPTION
    WHEN OTHERS THEN
      v_fail := v_fail + 1;
  END;
  BEGIN
    PERFORM * FROM dblink_get_result('turnover_b') AS t(id text);
  EXCEPTION
    WHEN OTHERS THEN
      NULL;
  END;

  PERFORM dblink_disconnect('turnover_a');
  PERFORM dblink_disconnect('turnover_b');

  SELECT count(*) INTO v_n
  FROM public.bookings
  WHERE site_id = v_site
    AND status_id = v_confirmed;

  IF v_n IS DISTINCT FROM 1 OR v_ok < 1 THEN
    RAISE EXCEPTION
      'concurrent turnover attempts want exactly one winner, rows=% ok=% fail=%',
      v_n, v_ok, v_fail;
  END IF;

  RAISE NOTICE 'ok concurrent turnover attempts left one booking';

  DELETE FROM public.bookings WHERE site_id = v_site;
  DELETE FROM public.sites WHERE id = v_site;
  DELETE FROM public.campgrounds WHERE id = v_park;
  DELETE FROM public.profiles WHERE id IN (v_owner, v_guest, v_other_guest);
  DELETE FROM auth.users WHERE id IN (v_owner, v_guest, v_other_guest);
END;
$concurrent$;

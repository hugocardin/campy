-- Messaging SQL smoke (#191 slice 1).
--
-- Guest ↔ park threads, optional booking link, RLS (other guests and other
-- parks' owners cannot read or post), park owner / support admin reply.
-- Needs 20261224030000_messaging_slice1.sql.
-- Seeds rows inside one transaction, then ROLLBACKs.
--
-- Run via: npm run test:sql-smoke
-- Do not run against the shared/live Supabase project.

BEGIN;

DO $smoke$
DECLARE
  v_owner uuid := 'a1910001-0000-4000-8000-000000000001';
  v_other_owner uuid := 'a1910001-0000-4000-8000-000000000002';
  v_guest uuid := 'a1910001-0000-4000-8000-000000000003';
  v_other_guest uuid := 'a1910001-0000-4000-8000-000000000004';
  v_admin uuid := 'a1910001-0000-4000-8000-000000000005';
  v_park uuid := 'a1910001-0000-4000-8000-000000000010';
  v_other_park uuid := 'a1910001-0000-4000-8000-000000000012';
  v_site uuid := 'a1910001-0000-4000-8000-000000000021';
  v_other_site uuid := 'a1910001-0000-4000-8000-000000000022';

  v_owner_role_id integer;
  v_user_role_id integer;
  v_admin_role_id integer;
  v_site_type_id integer;
  v_confirmed_id integer;

  owner_jwt text;
  other_owner_jwt text;
  guest_jwt text;
  other_guest_jwt text;
  admin_jwt text;
  anon_jwt text := json_build_object('role', 'anon')::text;

  v_in date;
  v_out date;
  v_booking uuid;
  v_thread uuid;
  v_booking_thread uuid;
  v_other_thread uuid;
  v_n bigint;
  v_unread boolean;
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
    (v_owner, 'messaging-smoke-owner@example.com'),
    (v_other_owner, 'messaging-smoke-other-owner@example.com'),
    (v_guest, 'messaging-smoke-guest@example.com'),
    (v_other_guest, 'messaging-smoke-other-guest@example.com'),
    (v_admin, 'messaging-smoke-admin@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_owner, v_owner_role_id, 'Messaging Smoke Owner', 'messaging-smoke-owner@example.com'),
    (v_other_owner, v_owner_role_id, 'Messaging Smoke Other Owner', 'messaging-smoke-other-owner@example.com'),
    (v_guest, v_user_role_id, 'Messaging Smoke Guest', 'messaging-smoke-guest@example.com'),
    (v_other_guest, v_user_role_id, 'Messaging Smoke Other Guest', 'messaging-smoke-other-guest@example.com'),
    (v_admin, v_admin_role_id, 'Messaging Smoke Admin', 'messaging-smoke-admin@example.com')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        deleted_at = NULL,
        full_name = EXCLUDED.full_name;

  INSERT INTO public.campgrounds (
    id, owner_id, name, city, province, country, location, active,
    currency, commission_type_id, commission_value
  ) VALUES
    (
      v_park, v_owner, 'Messaging Smoke Park', 'Squamish', 'BC', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.16, 49.71), 4326)::public.geography,
      true, 'CAD', 1, 0
    ),
    (
      v_other_park, v_other_owner, 'Messaging Smoke Other Park', 'Banff', 'AB', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-123.11, 49.31), 4326)::public.geography,
      true, 'USD', 1, 0
    )
  ON CONFLICT (id) DO UPDATE
    SET owner_id = EXCLUDED.owner_id,
        active = EXCLUDED.active;

  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length
  ) VALUES
    (v_site, v_park, 'MSG-1', v_site_type_id, 40, '{}'::jsonb, 4, 'BACK_IN', 40),
    (v_other_site, v_other_park, 'MSG-2', v_site_type_id, 40, '{}'::jsonb, 4, 'BACK_IN', 40)
  ON CONFLICT (id) DO UPDATE
    SET campground_id = EXCLUDED.campground_id;

  owner_jwt := json_build_object('sub', v_owner::text, 'role', 'authenticated')::text;
  other_owner_jwt := json_build_object('sub', v_other_owner::text, 'role', 'authenticated')::text;
  guest_jwt := json_build_object('sub', v_guest::text, 'role', 'authenticated')::text;
  other_guest_jwt := json_build_object('sub', v_other_guest::text, 'role', 'authenticated')::text;
  admin_jwt := json_build_object('sub', v_admin::text, 'role', 'authenticated')::text;

  v_in := (timezone('utc', now()))::date + 21;
  v_out := v_in + 2;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);

  SELECT c.id INTO v_booking
  FROM public.create_booking(v_site, v_in, v_out, NULL, 2) AS c;
  IF v_booking IS NULL THEN
    RAISE EXCEPTION 'create_booking for messaging smoke returned no row';
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.bookings
  SET status_id = v_confirmed_id,
      hold_expires_at = NULL,
      updated_at = clock_timestamp()
  WHERE id = v_booking;

  -- Inactive park hides the site from the guest; the booking park lookup still
  -- returns this guest's park and stays empty for another guest.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.campgrounds SET active = false WHERE id = v_park;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT count(*) INTO v_n FROM public.sites WHERE id = v_site;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'guest must not SELECT inactive park site, got %', v_n;
  END IF;
  SELECT count(*) INTO v_n
  FROM public.list_my_booking_parks() AS p
  WHERE p.booking_id = v_booking
    AND p.campground_id = v_park
    AND p.campground_name = 'Messaging Smoke Park';
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'guest booking park lookup want 1, got %', v_n;
  END IF;

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', other_guest_jwt, true);
  SELECT count(*) INTO v_n
  FROM public.list_my_booking_parks() AS p
  WHERE p.booking_id = v_booking;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'other guest must not see booking park, got %', v_n;
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.campgrounds SET active = true WHERE id = v_park;

  -- Guest starts a park-detail thread.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);

  SELECT public.start_message_thread(v_park, NULL, '  Hello park  ') INTO v_thread;
  IF v_thread IS NULL THEN
    RAISE EXCEPTION 'start_message_thread park path returned null';
  END IF;

  SELECT count(*) INTO v_n FROM public.message_threads WHERE id = v_thread;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'guest must SELECT own thread, got %', v_n;
  END IF;

  SELECT count(*) INTO v_n FROM public.messages WHERE thread_id = v_thread;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'guest must SELECT own messages, got %', v_n;
  END IF;

  SELECT t.unread INTO v_unread
  FROM public.list_my_message_threads() AS t
  WHERE t.id = v_thread;
  IF v_unread IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'guest unread after own send want false, got %', v_unread;
  END IF;

  -- Guest starts a booking-linked thread.
  SELECT public.start_message_thread(v_park, v_booking, 'About my stay') INTO v_booking_thread;
  IF v_booking_thread IS NULL OR v_booking_thread = v_thread THEN
    RAISE EXCEPTION 'booking thread must be distinct from park thread';
  END IF;

  -- Reusing the park thread appends rather than creating a second unlinked row.
  PERFORM public.start_message_thread(v_park, NULL, 'Follow up');
  SELECT count(*) INTO v_n
  FROM public.message_threads
  WHERE guest_user_id = v_guest AND campground_id = v_park AND booking_id IS NULL;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'unlinked park thread must stay unique, got %', v_n;
  END IF;

  -- Direct client writes denied.
  BEGIN
    INSERT INTO public.message_threads (campground_id, guest_user_id)
    VALUES (v_park, v_guest);
    RAISE EXCEPTION 'guest INSERT on message_threads must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'guest INSERT threads want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  BEGIN
    INSERT INTO public.messages (thread_id, sender_user_id, body)
    VALUES (v_thread, v_guest, 'direct');
    RAISE EXCEPTION 'guest INSERT on messages must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'guest INSERT messages want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  -- Other guest cannot read or post.
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', other_guest_jwt, true);

  SELECT count(*) INTO v_n FROM public.message_threads WHERE id = v_thread;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'other guest must not SELECT thread, got %', v_n;
  END IF;
  SELECT count(*) INTO v_n FROM public.messages WHERE thread_id = v_thread;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'other guest must not SELECT messages, got %', v_n;
  END IF;

  BEGIN
    PERFORM public.post_message(v_thread, 'intrude');
    RAISE EXCEPTION 'other guest post_message must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'other guest post want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  BEGIN
    PERFORM public.get_message_thread(v_thread);
    RAISE EXCEPTION 'other guest get_message_thread must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'other guest get thread want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  BEGIN
    PERFORM public.start_message_thread(v_park, v_booking, 'not my booking');
    RAISE EXCEPTION 'other guest must not start from another guest booking';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'other guest booking start want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  -- Other park owner cannot read or post or list this park.
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', other_owner_jwt, true);

  SELECT count(*) INTO v_n FROM public.message_threads WHERE id = v_thread;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'other park owner must not SELECT thread, got %', v_n;
  END IF;

  BEGIN
    PERFORM public.post_message(v_thread, 'wrong park');
    RAISE EXCEPTION 'other park owner post_message must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'other park owner post want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  BEGIN
    PERFORM * FROM public.list_campground_message_threads(v_park);
    RAISE EXCEPTION 'other park owner list must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'other park owner list want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  -- Park owner can read, list, and reply.
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);

  SELECT count(*) INTO v_n FROM public.message_threads WHERE id = v_thread;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'park owner must SELECT thread, got %', v_n;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.list_campground_message_threads(v_park) AS t
  WHERE t.id = v_thread AND t.unread IS TRUE;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'park owner unread list want 1, got %', v_n;
  END IF;

  PERFORM public.mark_message_thread_read(v_thread);
  SELECT t.unread INTO v_unread
  FROM public.list_campground_message_threads(v_park) AS t
  WHERE t.id = v_thread;
  IF v_unread IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'park unread after mark read want false, got %', v_unread;
  END IF;

  PERFORM public.post_message(v_thread, 'We can help');

  BEGIN
    PERFORM public.start_message_thread(v_park, NULL, 'owner start');
    RAISE EXCEPTION 'park owner must not start a guest thread on own park';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '42501' THEN
        RAISE EXCEPTION 'owner start want 42501, got % / %', err_state, err_msg;
      END IF;
  END;

  -- Guest sees owner reply as unread, then marks read.
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);

  SELECT t.unread INTO v_unread
  FROM public.list_my_message_threads() AS t
  WHERE t.id = v_thread;
  IF v_unread IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'guest unread after park reply want true, got %', v_unread;
  END IF;

  -- Marking only up to an earlier timestamp must leave the newer reply unread.
  PERFORM public.mark_message_thread_read(
    v_thread,
    clock_timestamp() - interval '1 hour'
  );
  SELECT t.unread INTO v_unread
  FROM public.list_my_message_threads() AS t
  WHERE t.id = v_thread;
  IF v_unread IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'guest unread after partial mark want true, got %', v_unread;
  END IF;

  PERFORM public.mark_message_thread_read(v_thread);
  SELECT t.unread INTO v_unread
  FROM public.list_my_message_threads() AS t
  WHERE t.id = v_thread;
  IF v_unread IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'guest unread after mark read want false, got %', v_unread;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.list_message_thread_messages(v_thread, NULL, NULL) AS m;
  IF v_n < 3 THEN
    RAISE EXCEPTION 'guest must list thread messages, got %', v_n;
  END IF;

  -- Support admin can read and reply on any park.
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', admin_jwt, true);

  SELECT count(*) INTO v_n FROM public.message_threads WHERE campground_id = v_park;
  IF v_n < 2 THEN
    RAISE EXCEPTION 'support admin must SELECT park threads, got %', v_n;
  END IF;
  PERFORM public.post_message(v_booking_thread, 'Admin reply');

  -- Other guest can start their own thread; first guest still cannot see it.
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', other_guest_jwt, true);
  SELECT public.start_message_thread(v_park, NULL, 'Other guest hello') INTO v_other_thread;

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT count(*) INTO v_n FROM public.message_threads WHERE id = v_other_thread;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'guest must not SELECT another guest thread, got %', v_n;
  END IF;

  -- Anon cannot read.
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);
  BEGIN
    SELECT count(*) INTO v_n FROM public.message_threads;
    IF v_n IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'anon SELECT threads want 0 or privilege error, got %', v_n;
    END IF;
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;

  -- Empty body rejected.
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  BEGIN
    PERFORM public.post_message(v_thread, '   ');
    RAISE EXCEPTION 'blank body must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '22023' THEN
        RAISE EXCEPTION 'blank body want 22023, got % / %', err_state, err_msg;
      END IF;
  END;

  RAISE NOTICE 'messaging smoke passed (guest start, booking link, RLS, park reply)';
END;
$smoke$;

ROLLBACK;

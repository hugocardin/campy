-- Messaging SQL smoke (#191 slice 1, #216 pagination).
--
-- Guest ↔ park threads, optional booking link, RLS (other guests and other
-- parks' owners cannot read or post), park owner / support admin reply.
-- Inbox and thread keyset pagination (cursor boundary, ties, end of list,
-- backward + forward message cursors).
-- Needs 20261224030000_messaging_slice1.sql and
-- 20261224080000_messaging_pagination.sql.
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
  v_page1_id uuid;
  v_page1_at timestamptz;
  v_page2_id uuid;
  v_tie_at timestamptz := clock_timestamp() + interval '2 hours';
  v_tie_msg_at timestamptz;
  v_msg_ids uuid[];
  v_first_id uuid;
  v_first_at timestamptz;
  v_last_id uuid;
  v_last_at timestamptz;
  v_oldest_kept_id uuid;
  v_oldest_kept_at timestamptz;
  v_tied_lo uuid;
  v_tied_hi uuid;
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

  -- Pagination (#216). Uses the three park threads already created above
  -- (guest park, guest booking, other guest) plus extra messages.
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);

  SELECT count(*) INTO v_n FROM public.list_campground_message_threads(v_park);
  IF v_n < 3 THEN
    RAISE EXCEPTION 'park inbox needs at least 3 threads for pagination, got %', v_n;
  END IF;

  SELECT t.id, t.last_message_at
  INTO v_page1_id, v_page1_at
  FROM public.list_campground_message_threads(
    v_park, NULL, NULL, 1
  ) AS t
  ORDER BY t.last_message_at DESC NULLS LAST, t.id DESC
  LIMIT 1;
  IF v_page1_id IS NULL THEN
    RAISE EXCEPTION 'inbox pagination cursor boundary: first page empty';
  END IF;

  SELECT t.id INTO v_page2_id
  FROM public.list_campground_message_threads(
    v_park, v_page1_at, v_page1_id, 1
  ) AS t
  ORDER BY t.last_message_at DESC NULLS LAST, t.id DESC
  LIMIT 1;
  IF v_page2_id IS NULL OR v_page2_id = v_page1_id THEN
    RAISE EXCEPTION 'inbox pagination cursor boundary: second page missing or duplicate';
  END IF;

  -- inbox pagination cursor boundary: page 2 must be strictly older than page 1.
  SELECT count(*) INTO v_n
  FROM public.list_campground_message_threads(v_park, v_page1_at, v_page1_id, 100) AS t
  WHERE t.id = v_page1_id;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'inbox pagination cursor boundary: page 1 id leaked into page 2';
  END IF;

  -- inbox pagination tie-break: equal last_message_at orders by id DESC.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.message_threads
  SET last_message_at = v_tie_at
  WHERE id IN (v_thread, v_booking_thread);

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);

  SELECT t.id INTO v_page1_id
  FROM public.list_campground_message_threads(v_park, NULL, NULL, 1) AS t
  WHERE t.last_message_at = v_tie_at;
  -- The newest remaining thread may still sort first if other_guest is newer.
  -- Force the two tied threads to the top by parking the other-guest thread.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.message_threads
  SET last_message_at = v_tie_at - interval '1 hour'
  WHERE id = v_other_thread;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);

  SELECT t.id INTO v_tied_hi
  FROM public.list_campground_message_threads(v_park, NULL, NULL, 1) AS t
  ORDER BY t.last_message_at DESC NULLS LAST, t.id DESC
  LIMIT 1;
  SELECT t.id INTO v_tied_lo
  FROM public.list_campground_message_threads(
    v_park, v_tie_at, v_tied_hi, 1
  ) AS t
  ORDER BY t.last_message_at DESC NULLS LAST, t.id DESC
  LIMIT 1;
  IF v_tied_hi IS NULL OR v_tied_lo IS NULL OR v_tied_hi = v_tied_lo THEN
    RAISE EXCEPTION 'inbox pagination tie-break: expected two tied ids';
  END IF;
  IF v_tied_hi < v_tied_lo THEN
    RAISE EXCEPTION 'inbox pagination tie-break: want id DESC, got % then %',
      v_tied_hi, v_tied_lo;
  END IF;
  IF v_tied_hi NOT IN (v_thread, v_booking_thread)
     OR v_tied_lo NOT IN (v_thread, v_booking_thread) THEN
    RAISE EXCEPTION 'inbox pagination tie-break: tied page ids unexpected';
  END IF;

  -- inbox pagination end of list: asking past the last cursor returns no rows.
  SELECT count(*) INTO v_n
  FROM public.list_campground_message_threads(v_park, NULL, NULL, 100) AS all_rows;
  SELECT t.id, t.last_message_at
  INTO v_page2_id, v_page1_at
  FROM public.list_campground_message_threads(v_park, NULL, NULL, 100) AS t
  ORDER BY t.last_message_at ASC NULLS FIRST, t.id ASC
  LIMIT 1;
  SELECT count(*) INTO v_n
  FROM public.list_campground_message_threads(
    v_park, v_page1_at, v_page2_id, 25
  ) AS t;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'inbox pagination end of list: want 0 rows after last cursor, got %', v_n;
  END IF;

  -- Guest inbox uses the same keyset.
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT count(*) INTO v_n FROM public.list_my_message_threads();
  IF v_n < 2 THEN
    RAISE EXCEPTION 'guest inbox pagination seed want >=2, got %', v_n;
  END IF;
  SELECT t.id, t.last_message_at INTO v_page1_id, v_page1_at
  FROM public.list_my_message_threads(NULL, NULL, 1) AS t
  ORDER BY t.last_message_at DESC NULLS LAST, t.id DESC
  LIMIT 1;
  SELECT count(*) INTO v_n
  FROM public.list_my_message_threads(v_page1_at, v_page1_id, 25) AS t
  WHERE t.id = v_page1_id;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'guest inbox pagination cursor must exclude the previous id';
  END IF;

  BEGIN
    PERFORM * FROM public.list_my_message_threads(NULL, NULL, 101);
    RAISE EXCEPTION 'p_limit 101 must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '22023' THEN
        RAISE EXCEPTION 'p_limit 101 want 22023, got % / %', err_state, err_msg;
      END IF;
  END;

  -- thread messages: post enough rows, then check latest page, backward, forward.
  PERFORM public.post_message(v_thread, 'page-a');
  PERFORM public.post_message(v_thread, 'page-b');
  PERFORM public.post_message(v_thread, 'page-c');
  PERFORM public.post_message(v_thread, 'page-d');

  SELECT array_agg(m.id ORDER BY m.created_at, m.id)
  INTO v_msg_ids
  FROM public.list_message_thread_messages(v_thread, NULL, NULL) AS m;
  IF v_msg_ids IS NULL OR array_length(v_msg_ids, 1) < 5 THEN
    RAISE EXCEPTION 'thread messages seed too small';
  END IF;

  SELECT m.id, m.created_at INTO v_last_id, v_last_at
  FROM public.list_message_thread_messages(v_thread, NULL, NULL, NULL, NULL, 2) AS m
  ORDER BY m.created_at DESC, m.id DESC
  LIMIT 1;
  SELECT count(*) INTO v_n
  FROM public.list_message_thread_messages(v_thread, NULL, NULL, NULL, NULL, 2) AS m;
  IF v_n IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'latest thread page want 2, got %', v_n;
  END IF;

  SELECT m.id, m.created_at INTO v_oldest_kept_id, v_oldest_kept_at
  FROM public.list_message_thread_messages(v_thread, NULL, NULL, NULL, NULL, 2) AS m
  ORDER BY m.created_at, m.id
  LIMIT 1;

  -- thread messages backward cursor: older page is strictly before the oldest kept.
  SELECT count(*) INTO v_n
  FROM public.list_message_thread_messages(
    v_thread, NULL, NULL, v_oldest_kept_at, v_oldest_kept_id, 50
  ) AS m
  WHERE m.id = v_oldest_kept_id OR m.id = v_last_id;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'thread messages backward cursor leaked a newer id';
  END IF;
  SELECT count(*) INTO v_n
  FROM public.list_message_thread_messages(
    v_thread, NULL, NULL, v_oldest_kept_at, v_oldest_kept_id, 50
  ) AS m;
  IF v_n < 1 THEN
    RAISE EXCEPTION 'thread messages backward cursor returned no older rows';
  END IF;

  SELECT m.id, m.created_at INTO v_first_id, v_first_at
  FROM public.list_message_thread_messages(v_thread, NULL, NULL) AS m
  ORDER BY m.created_at, m.id
  LIMIT 1;

  -- thread messages forward cursor: after the first id returns later rows only.
  SELECT count(*) INTO v_n
  FROM public.list_message_thread_messages(v_thread, v_first_at, v_first_id) AS m
  WHERE m.id = v_first_id;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'thread messages forward cursor included the cursor id';
  END IF;
  SELECT count(*) INTO v_n
  FROM public.list_message_thread_messages(v_thread, v_first_at, v_first_id) AS m;
  IF v_n < 1 THEN
    RAISE EXCEPTION 'thread messages forward cursor returned no newer rows';
  END IF;
  SELECT count(*) INTO v_n
  FROM public.list_message_thread_messages(v_thread, v_last_at, v_last_id) AS m;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'thread messages forward cursor at newest want 0, got %', v_n;
  END IF;

  -- Same-timestamp message tie-break uses id.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  v_tie_msg_at := clock_timestamp() + interval '3 hours';
  INSERT INTO public.messages (id, thread_id, sender_user_id, body, created_at)
  VALUES
    (
      'a1910001-0000-4000-8000-0000000000a1',
      v_thread,
      v_guest,
      'tie-lo',
      v_tie_msg_at
    ),
    (
      'a1910001-0000-4000-8000-0000000000a2',
      v_thread,
      v_guest,
      'tie-hi',
      v_tie_msg_at
    );

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);

  SELECT m.id INTO v_tied_hi
  FROM public.list_message_thread_messages(
    v_thread, NULL, NULL, NULL, NULL, 1
  ) AS m
  ORDER BY m.created_at DESC, m.id DESC
  LIMIT 1;
  IF v_tied_hi IS DISTINCT FROM 'a1910001-0000-4000-8000-0000000000a2'::uuid THEN
    RAISE EXCEPTION 'message pagination tie-break latest want hi id, got %', v_tied_hi;
  END IF;
  SELECT m.id INTO v_tied_lo
  FROM public.list_message_thread_messages(
    v_thread,
    NULL,
    NULL,
    v_tie_msg_at,
    'a1910001-0000-4000-8000-0000000000a2',
    1
  ) AS m
  ORDER BY m.created_at DESC, m.id DESC
  LIMIT 1;
  IF v_tied_lo IS DISTINCT FROM 'a1910001-0000-4000-8000-0000000000a1'::uuid THEN
    RAISE EXCEPTION 'message pagination tie-break older want lo id, got %', v_tied_lo;
  END IF;

  -- NULL last_message_at cursor: cross from a dated thread into the
  -- NULLS LAST tail, then page between two NULL-timestamp threads by id.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.message_threads
  SET last_message_at = clock_timestamp()
  WHERE id = v_other_thread;
  UPDATE public.message_threads
  SET last_message_at = NULL
  WHERE id IN (v_thread, v_booking_thread);

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);

  SELECT t.id, t.last_message_at
  INTO v_page1_id, v_page1_at
  FROM public.list_campground_message_threads(v_park, NULL, NULL, 1) AS t
  ORDER BY t.last_message_at DESC NULLS LAST, t.id DESC
  LIMIT 1;
  IF v_page1_id IS DISTINCT FROM v_other_thread OR v_page1_at IS NULL THEN
    RAISE EXCEPTION 'inbox NULL cursor: dated thread should sort first, got % / %',
      v_page1_id, v_page1_at;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.list_campground_message_threads(
    v_park, v_page1_at, v_page1_id, 100
  ) AS t;
  IF v_n IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'inbox NULL cursor: want 2 NULL-timestamp threads after dated cursor, got %', v_n;
  END IF;
  SELECT count(*) INTO v_n
  FROM public.list_campground_message_threads(
    v_park, v_page1_at, v_page1_id, 100
  ) AS t
  WHERE t.last_message_at IS NOT NULL OR t.id = v_other_thread;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'inbox NULL cursor: dated cursor leaked a non-NULL thread';
  END IF;

  IF v_thread > v_booking_thread THEN
    v_tied_hi := v_thread;
    v_tied_lo := v_booking_thread;
  ELSE
    v_tied_hi := v_booking_thread;
    v_tied_lo := v_thread;
  END IF;

  SELECT t.id INTO v_page2_id
  FROM public.list_campground_message_threads(v_park, NULL, v_tied_hi, 1) AS t
  ORDER BY t.id DESC
  LIMIT 1;
  IF v_page2_id IS DISTINCT FROM v_tied_lo THEN
    RAISE EXCEPTION 'inbox NULL cursor: NULL id page want %, got %', v_tied_lo, v_page2_id;
  END IF;
  SELECT count(*) INTO v_n
  FROM public.list_campground_message_threads(v_park, NULL, v_tied_lo, 25) AS t;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'inbox NULL cursor: end of NULL tail want 0, got %', v_n;
  END IF;

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  SELECT t.id INTO v_page1_id
  FROM public.list_my_message_threads(NULL, NULL, 1) AS t
  ORDER BY t.id DESC
  LIMIT 1;
  IF v_page1_id IS DISTINCT FROM v_tied_hi THEN
    RAISE EXCEPTION 'guest inbox NULL cursor: first NULL page want %, got %',
      v_tied_hi, v_page1_id;
  END IF;
  SELECT t.id INTO v_page2_id
  FROM public.list_my_message_threads(NULL, v_page1_id, 1) AS t
  LIMIT 1;
  IF v_page2_id IS DISTINCT FROM v_tied_lo THEN
    RAISE EXCEPTION 'guest inbox NULL cursor: second NULL page want %, got %',
      v_tied_lo, v_page2_id;
  END IF;

  -- Cursor validation errors.
  BEGIN
    PERFORM * FROM public.list_my_message_threads(clock_timestamp(), NULL, 25);
    RAISE EXCEPTION 'before timestamp without id must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '22023' THEN
        RAISE EXCEPTION 'before timestamp without id want 22023, got % / %',
          err_state, err_msg;
      END IF;
  END;

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  BEGIN
    PERFORM * FROM public.list_campground_message_threads(
      v_park, clock_timestamp(), NULL, 25
    );
    RAISE EXCEPTION 'park before timestamp without id must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '22023' THEN
        RAISE EXCEPTION 'park before timestamp without id want 22023, got % / %',
          err_state, err_msg;
      END IF;
  END;

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  BEGIN
    PERFORM * FROM public.list_message_thread_messages(
      v_thread, clock_timestamp(), NULL
    );
    RAISE EXCEPTION 'partial after cursor must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '22023' THEN
        RAISE EXCEPTION 'partial after cursor want 22023, got % / %',
          err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM * FROM public.list_message_thread_messages(
      v_thread, NULL, NULL, clock_timestamp(), NULL, 50
    );
    RAISE EXCEPTION 'partial before cursor must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '22023' THEN
        RAISE EXCEPTION 'partial before cursor want 22023, got % / %',
          err_state, err_msg;
      END IF;
  END;
  BEGIN
    PERFORM * FROM public.list_message_thread_messages(
      v_thread,
      v_first_at,
      v_first_id,
      v_last_at,
      v_last_id,
      50
    );
    RAISE EXCEPTION 'combined forward and backward cursors must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
      IF err_state IS DISTINCT FROM '22023' THEN
        RAISE EXCEPTION 'combined cursors want 22023, got % / %',
          err_state, err_msg;
      END IF;
  END;

  RAISE NOTICE 'messaging smoke passed (guest start, booking link, RLS, park reply, pagination)';
END;
$smoke$;

ROLLBACK;

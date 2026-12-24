-- In-app notifications SQL smoke (#235).
-- Own-row read/update, other-user deny, platform-admin event settings RLS,
-- disabled events send nothing, critical events ignore opt-out, and turning
-- critical off follows saved preferences.
-- Needs 20261224210000_in_app_notifications.sql.
-- Seeds rows inside one transaction, then ROLLBACKs.
--
-- Run via: npm run test:sql-smoke
-- Do not run against the shared/live Supabase project.

BEGIN;

DO $smoke$
DECLARE
  v_guest uuid := 'a2350001-0000-4000-8000-000000000001';
  v_other uuid := 'a2350001-0000-4000-8000-000000000002';
  v_owner uuid := 'a2350001-0000-4000-8000-000000000003';
  v_platform uuid := 'a2350001-0000-4000-8000-000000000004';
  v_user_role_id integer;
  v_owner_role_id integer;
  v_platform_role_id integer;
  guest_jwt text;
  other_jwt text;
  owner_jwt text;
  platform_jwt text;
  v_id uuid;
  v_n bigint;
  v_allowed boolean;
  v_read timestamptz;
  v_critical boolean;
  err_state text;
BEGIN
  SELECT ur.id INTO v_user_role_id FROM public.user_roles AS ur WHERE ur.code = 'user';
  SELECT ur.id INTO v_owner_role_id FROM public.user_roles AS ur WHERE ur.code = 'owner';
  SELECT ur.id INTO v_platform_role_id FROM public.user_roles AS ur WHERE ur.code = 'platform_admin';
  IF v_user_role_id IS NULL OR v_owner_role_id IS NULL OR v_platform_role_id IS NULL THEN
    RAISE EXCEPTION 'user_roles missing for notifications smoke';
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO auth.users (id, email) VALUES
    (v_guest, 'notify-smoke-guest@example.com'),
    (v_other, 'notify-smoke-other@example.com'),
    (v_owner, 'notify-smoke-owner@example.com'),
    (v_platform, 'notify-smoke-platform@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_guest, v_user_role_id, 'Notify Smoke Guest', 'notify-smoke-guest@example.com'),
    (v_other, v_user_role_id, 'Notify Smoke Other', 'notify-smoke-other@example.com'),
    (v_owner, v_owner_role_id, 'Notify Smoke Owner', 'notify-smoke-owner@example.com'),
    (v_platform, v_platform_role_id, 'Notify Smoke Platform', 'notify-smoke-platform@example.com')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        deleted_at = NULL,
        full_name = EXCLUDED.full_name;

  -- Defaults: both channels on.
  SELECT public.notification_channel_enabled(v_guest, 'new_message', 'in_app')
    INTO v_allowed;
  IF v_allowed IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'new_message in-app must default on';
  END IF;
  SELECT public.notification_channel_enabled(v_guest, 'new_message', 'email')
    INTO v_allowed;
  IF v_allowed IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'new_message email must default on';
  END IF;

  -- Admin default_email off must win over the legacy column default of true.
  UPDATE public.notification_event_types
  SET default_email = false
  WHERE event_key = 'new_message';
  SELECT public.notification_channel_enabled(v_guest, 'new_message', 'email')
    INTO v_allowed;
  IF v_allowed IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'new_message default_email false must stop email';
  END IF;
  UPDATE public.notification_event_types
  SET default_email = true
  WHERE event_key = 'new_message';

  -- Legacy opt-out still forces email off when no preference row exists.
  UPDATE public.profiles
  SET email_on_new_message = false
  WHERE id = v_guest;
  SELECT public.notification_channel_enabled(v_guest, 'new_message', 'email')
    INTO v_allowed;
  IF v_allowed IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'legacy new_message email opt-out must still apply';
  END IF;
  UPDATE public.profiles
  SET email_on_new_message = true
  WHERE id = v_guest;

  -- A critical new_message event still emails a legacy opt-out.
  UPDATE public.notification_event_types
  SET critical = true
  WHERE event_key = 'new_message';
  UPDATE public.profiles
  SET email_on_new_message = false
  WHERE id = v_guest;
  SELECT public.notification_channel_enabled(v_guest, 'new_message', 'email')
    INTO v_allowed;
  IF v_allowed IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'critical new_message must email a legacy opt-out';
  END IF;
  UPDATE public.notification_event_types
  SET critical = false
  WHERE event_key = 'new_message';
  UPDATE public.profiles
  SET email_on_new_message = true
  WHERE id = v_guest;

  -- Guest cannot receive owner-only events.
  SELECT public.notification_channel_enabled(v_guest, 'new_booking', 'in_app')
    INTO v_allowed;
  IF v_allowed IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'guest must not receive new_booking';
  END IF;
  SELECT public.notification_channel_enabled(v_owner, 'new_booking', 'email')
    INTO v_allowed;
  IF v_allowed IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'owner must receive new_booking by default';
  END IF;

  v_id := public.emit_in_app_notification(
    v_guest,
    'new_message',
    'smoke-msg-1',
    '/profile/messages/a2350001-0000-4000-8000-000000000099',
    '{"parkName":"Smoke Park"}'::jsonb
  );
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'default in-app emit must insert';
  END IF;

  -- Preference combinations for new_booking email/in-app.
  INSERT INTO public.user_notification_preferences (user_id, event_key, in_app, email)
  VALUES (v_owner, 'new_booking', true, false);
  SELECT public.notification_channel_enabled(v_owner, 'new_booking', 'in_app') INTO v_allowed;
  IF v_allowed IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'in-app only must keep in-app';
  END IF;
  SELECT public.notification_channel_enabled(v_owner, 'new_booking', 'email') INTO v_allowed;
  IF v_allowed IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'in-app only must stop email';
  END IF;

  UPDATE public.user_notification_preferences
  SET in_app = false, email = true
  WHERE user_id = v_owner AND event_key = 'new_booking';
  SELECT public.notification_channel_enabled(v_owner, 'new_booking', 'in_app') INTO v_allowed;
  IF v_allowed IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'email only must stop in-app';
  END IF;
  v_id := public.emit_in_app_notification(
    v_owner, 'new_booking', 'smoke-book-1', '/platformAdmin', '{}'::jsonb
  );
  IF v_id IS NOT NULL THEN
    RAISE EXCEPTION 'email-only preference must skip in-app insert';
  END IF;

  UPDATE public.user_notification_preferences
  SET in_app = false, email = false
  WHERE user_id = v_owner AND event_key = 'new_booking';
  SELECT public.notification_channel_enabled(v_owner, 'new_booking', 'email') INTO v_allowed;
  IF v_allowed IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'both off must stop email';
  END IF;

  -- Critical ignores saved opt-out.
  INSERT INTO public.user_notification_preferences (user_id, event_key, in_app, email)
  VALUES (v_guest, 'park_cancelled_booking', false, false)
  ON CONFLICT (user_id, event_key) DO UPDATE SET in_app = false, email = false;
  SELECT public.notification_channel_enabled(v_guest, 'park_cancelled_booking', 'in_app')
    INTO v_allowed;
  IF v_allowed IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'critical park cancel must ignore in-app opt-out';
  END IF;
  SELECT public.notification_channel_enabled(v_guest, 'booking_moved_site', 'email')
    INTO v_allowed;
  IF v_allowed IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'critical site move must always email';
  END IF;

  -- Disabled event sends nothing, even when critical.
  UPDATE public.notification_event_types
  SET enabled = false
  WHERE event_key = 'park_cancelled_booking';
  SELECT public.notification_channel_enabled(v_guest, 'park_cancelled_booking', 'email')
    INTO v_allowed;
  IF v_allowed IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'disabled event must send nothing';
  END IF;
  UPDATE public.notification_event_types
  SET enabled = true
  WHERE event_key = 'park_cancelled_booking';

  -- Turning critical off follows saved preference.
  UPDATE public.notification_event_types
  SET critical = false
  WHERE event_key = 'park_cancelled_booking';
  SELECT public.notification_channel_enabled(v_guest, 'park_cancelled_booking', 'in_app')
    INTO v_allowed;
  IF v_allowed IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'non-critical event must follow saved opt-out';
  END IF;
  UPDATE public.notification_event_types
  SET critical = true
  WHERE event_key = 'park_cancelled_booking';

  guest_jwt := json_build_object('sub', v_guest::text, 'role', 'authenticated')::text;
  other_jwt := json_build_object('sub', v_other::text, 'role', 'authenticated')::text;
  owner_jwt := json_build_object('sub', v_owner::text, 'role', 'authenticated')::text;
  platform_jwt := json_build_object('sub', v_platform::text, 'role', 'authenticated')::text;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);

  SELECT COUNT(*) INTO v_n FROM public.notifications WHERE recipient_user_id = v_guest;
  IF v_n < 1 THEN
    RAISE EXCEPTION 'guest must read own notifications';
  END IF;

  SELECT COUNT(*) INTO v_n FROM public.notifications WHERE recipient_user_id = v_other;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'guest must not read another user notifications';
  END IF;

  UPDATE public.notifications
  SET read_at = clock_timestamp()
  WHERE recipient_user_id = v_guest AND dedupe_key = 'smoke-msg-1';
  SELECT read_at INTO v_read
  FROM public.notifications
  WHERE recipient_user_id = v_guest AND dedupe_key = 'smoke-msg-1';
  IF v_read IS NULL THEN
    RAISE EXCEPTION 'guest must mark own notification read';
  END IF;

  PERFORM set_config('request.jwt.claims', other_jwt, true);
  UPDATE public.notifications
  SET read_at = clock_timestamp()
  WHERE dedupe_key = 'smoke-msg-1';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'other user must not update guest notification, updated %', v_n;
  END IF;

  -- Non-platform-admins cannot read event settings.
  BEGIN
    SELECT COUNT(*) INTO v_n FROM public.notification_event_types;
    IF v_n IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'guest must not read notification_event_types, got %', v_n;
    END IF;
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;

  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  BEGIN
    UPDATE public.notification_event_types
    SET enabled = false
    WHERE event_key = 'new_message';
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'owner must not update event settings, updated %', v_n;
    END IF;
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;

  PERFORM set_config('request.jwt.claims', platform_jwt, true);
  SELECT COUNT(*) INTO v_n FROM public.notification_event_types;
  IF v_n < 5 THEN
    RAISE EXCEPTION 'platform admin must read event settings, got %', v_n;
  END IF;

  UPDATE public.notification_event_types
  SET default_email = false
  WHERE event_key = 'new_message';
  SELECT COUNT(*) INTO v_n
  FROM public.notification_event_type_audit
  WHERE event_key = 'new_message';
  IF v_n < 1 THEN
    RAISE EXCEPTION 'platform admin event change must be audited';
  END IF;

  -- Restore default so later assertions in this transaction stay isolated.
  UPDATE public.notification_event_types
  SET default_email = true
  WHERE event_key = 'new_message';

  SELECT critical INTO v_critical
  FROM public.notification_event_types
  WHERE event_key = 'booking_moved_site';
  IF v_critical IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'site move must stay critical by default';
  END IF;

  RAISE NOTICE 'notifications smoke passed';
END;
$smoke$;

ROLLBACK;

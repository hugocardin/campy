-- Message email preference smoke (#191 slice 2).
--
-- profiles.email_on_new_message defaults true, is guest-writable on the
-- caller's own row, and is not writable on someone else's row.
-- Needs 20261224060000_message_email_alerts.sql.
-- Seeds rows inside one transaction, then ROLLBACKs.
--
-- Run via: npm run test:sql-smoke
-- Do not run against the shared/live Supabase project.

BEGIN;

DO $smoke$
DECLARE
  v_guest uuid := 'a1912001-0000-4000-8000-000000000001';
  v_other uuid := 'a1912001-0000-4000-8000-000000000002';
  v_user_role_id integer;
  guest_jwt text;
  v_pref boolean;
  v_n bigint;
  err_state text;
BEGIN
  SELECT ur.id INTO v_user_role_id FROM public.user_roles AS ur WHERE ur.code = 'user';
  IF v_user_role_id IS NULL THEN
    RAISE EXCEPTION 'user_roles missing user';
  END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO auth.users (id, email) VALUES
    (v_guest, 'message-alert-smoke-guest@example.com'),
    (v_other, 'message-alert-smoke-other@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_guest, v_user_role_id, 'Message Alert Smoke Guest', 'message-alert-smoke-guest@example.com'),
    (v_other, v_user_role_id, 'Message Alert Smoke Other', 'message-alert-smoke-other@example.com')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        deleted_at = NULL,
        full_name = EXCLUDED.full_name;

  SELECT p.email_on_new_message INTO v_pref
  FROM public.profiles AS p
  WHERE p.id = v_guest;
  IF v_pref IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'email_on_new_message must default true, got %', v_pref;
  END IF;

  guest_jwt := json_build_object('sub', v_guest::text, 'role', 'authenticated')::text;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);

  UPDATE public.profiles
  SET email_on_new_message = false
  WHERE id = v_guest;
  SELECT p.email_on_new_message INTO v_pref
  FROM public.profiles AS p
  WHERE p.id = v_guest;
  IF v_pref IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'guest must update own email_on_new_message, got %', v_pref;
  END IF;

  UPDATE public.profiles
  SET email_on_new_message = false
  WHERE id = v_other;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'guest must not update another profile preference, updated %', v_n;
  END IF;

  BEGIN
    UPDATE public.profiles
    SET email_booking_updates = email_booking_updates
    WHERE id = v_guest;
  EXCEPTION
    WHEN insufficient_privilege THEN
      GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE;
      RAISE EXCEPTION 'own-row booking pref update should remain granted, got %', err_state;
  END;

  RAISE NOTICE 'message email alerts smoke passed (default true, own-row update, other-row deny)';
END;
$smoke$;

ROLLBACK;

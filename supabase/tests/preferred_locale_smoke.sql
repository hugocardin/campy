-- preferred_locale constraint, own-row RLS, and sign-up seed guard (#242).
--
-- Run via: npm run test:sql-smoke
-- Do not run against the shared/live Supabase project.

BEGIN;

DO $smoke$
DECLARE
  v_guest uuid := 'a2420000-0000-4000-8000-000000000002';
  v_other uuid := 'a2420000-0000-4000-8000-000000000003';
  v_user_role_id integer;
  v_pref text;
  v_n integer;
  guest_jwt text := json_build_object(
    'sub', 'a2420000-0000-4000-8000-000000000002',
    'role', 'authenticated'
  )::text;
  other_jwt text := json_build_object(
    'sub', 'a2420000-0000-4000-8000-000000000003',
    'role', 'authenticated'
  )::text;
  anon_jwt text := json_build_object('role', 'anon')::text;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'profiles'
      AND column_name = 'preferred_locale'
  ) THEN
    RAISE EXCEPTION 'profiles.preferred_locale column missing';
  END IF;

  SELECT id INTO v_user_role_id FROM public.user_roles WHERE code = 'user';
  IF v_user_role_id IS NULL THEN
    RAISE EXCEPTION 'fixture lookups missing';
  END IF;

  INSERT INTO auth.users (id, email) VALUES
    (v_guest, 'guest-242@example.test'),
    (v_other, 'other-242@example.test')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_guest, v_user_role_id, 'Locale Guest', 'guest-242@example.test'),
    (v_other, v_user_role_id, 'Locale Other', 'other-242@example.test')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        deleted_at = NULL,
        preferred_locale = NULL;

  -- Sign-up seed only when unset.
  UPDATE public.profiles
  SET preferred_locale = 'fr'
  WHERE id = v_guest
    AND preferred_locale IS NULL;
  SELECT preferred_locale INTO v_pref FROM public.profiles WHERE id = v_guest;
  IF v_pref IS DISTINCT FROM 'fr' THEN
    RAISE EXCEPTION 'unset preferred_locale should seed to fr, got %', v_pref;
  END IF;

  UPDATE public.profiles
  SET preferred_locale = 'es'
  WHERE id = v_guest
    AND preferred_locale IS NULL;
  SELECT preferred_locale INTO v_pref FROM public.profiles WHERE id = v_guest;
  IF v_pref IS DISTINCT FROM 'fr' THEN
    RAISE EXCEPTION 'sign-up seed must not overwrite a set preferred_locale, got %', v_pref;
  END IF;

  UPDATE public.profiles
  SET preferred_locale = NULL
  WHERE id = v_guest;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);

  UPDATE public.profiles
  SET preferred_locale = 'es'
  WHERE id = v_guest;
  SELECT preferred_locale INTO v_pref FROM public.profiles WHERE id = v_guest;
  IF v_pref IS DISTINCT FROM 'es' THEN
    RAISE EXCEPTION 'guest should update own preferred_locale, got %', v_pref;
  END IF;

  UPDATE public.profiles
  SET preferred_locale = 'fr'
  WHERE id = v_other;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'guest must not update another profile locale';
  END IF;

  BEGIN
    UPDATE public.profiles
    SET preferred_locale = 'de'
    WHERE id = v_guest;
    RAISE EXCEPTION 'de preferred_locale should fail the check';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
  END;

  RESET ROLE;
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);
  BEGIN
    UPDATE public.profiles SET preferred_locale = 'fr' WHERE id = v_guest;
    RAISE EXCEPTION 'anon must not update preferred_locale';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;
  RESET ROLE;

  RAISE NOTICE 'preferred locale smoke passed';
END;
$smoke$;

ROLLBACK;

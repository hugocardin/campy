-- Guest assistant daily cap smoke (#90 slice 3).
-- Unauthorized callers cannot claim a message. A signed-in guest can claim
-- until the cap, then the next claim is refused. Clients cannot insert usage
-- rows. Run via npm run test:sql-smoke. Do not run against shared Supabase.

BEGIN;

DO $smoke$
DECLARE
  v_guest uuid := 'a0903001-0000-4000-8000-000000000001';
  v_other uuid := 'a0903001-0000-4000-8000-000000000002';
  v_user_role_id integer;
  guest_jwt text;
  other_jwt text;
  v_claim jsonb;
  v_usage uuid;
  v_n integer;
  v_model text;
BEGIN
  SELECT ur.id INTO v_user_role_id FROM public.user_roles AS ur WHERE ur.code = 'user';
  IF v_user_role_id IS NULL THEN
    RAISE EXCEPTION 'user_roles missing user';
  END IF;

  INSERT INTO auth.users (id, email) VALUES
    (v_guest, 'guest-assistant-smoke@example.com'),
    (v_other, 'guest-assistant-smoke-other@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_guest, v_user_role_id, 'Guest Assistant Smoke', 'guest-assistant-smoke@example.com'),
    (v_other, v_user_role_id, 'Guest Assistant Other', 'guest-assistant-smoke-other@example.com')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        deleted_at = NULL;

  guest_jwt := json_build_object('sub', v_guest::text, 'role', 'authenticated')::text;
  other_jwt := json_build_object('sub', v_other::text, 'role', 'authenticated')::text;

  EXECUTE 'SET LOCAL ROLE anon';
  BEGIN
    PERFORM public.claim_guest_assistant_message(2);
    RAISE EXCEPTION 'anon claim must be rejected';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      IF SQLSTATE <> '42501' THEN
        RAISE;
      END IF;
  END;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  v_claim := public.claim_guest_assistant_message(2);
  IF coalesce((v_claim->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'first guest claim want ok, got %', v_claim;
  END IF;
  v_usage := (v_claim->>'usage_id')::uuid;
  PERFORM public.record_guest_assistant_usage(
    v_usage, 'grok-4-1-fast-non-reasoning', 11, 5, 16, 42
  );
  BEGIN
    PERFORM public.record_guest_assistant_usage(
      v_usage, 'overwrite', 0, 0, 0, 0
    );
    RAISE EXCEPTION 'usage metadata must be write-once';
  EXCEPTION
    WHEN no_data_found THEN
      NULL;
    WHEN OTHERS THEN
      IF SQLSTATE <> 'P0002' THEN
        RAISE;
      END IF;
  END;
  v_claim := public.claim_guest_assistant_message(2);
  IF coalesce((v_claim->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'second guest claim want ok, got %', v_claim;
  END IF;
  v_claim := public.claim_guest_assistant_message(2);
  IF coalesce((v_claim->>'ok')::boolean, true) IS NOT FALSE
     OR v_claim->>'reason' IS DISTINCT FROM 'daily_cap' THEN
    RAISE EXCEPTION 'third guest claim want daily_cap, got %', v_claim;
  END IF;

  BEGIN
    INSERT INTO public.guest_assistant_usage (user_id)
    VALUES (v_guest);
    RAISE EXCEPTION 'client insert of usage must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;

  SELECT count(*) INTO v_n
  FROM public.guest_assistant_usage AS u
  WHERE u.user_id = v_guest;
  IF v_n IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'guest should read own usage rows, got %', v_n;
  END IF;

  SELECT u.model INTO v_model
  FROM public.guest_assistant_usage AS u
  WHERE u.id = v_usage;
  IF v_model IS DISTINCT FROM 'grok-4-1-fast-non-reasoning' THEN
    RAISE EXCEPTION 'guest usage record want model grok-4-1-fast-non-reasoning, got %', v_model;
  END IF;

  PERFORM set_config('request.jwt.claims', other_jwt, true);
  SELECT count(*) INTO v_n
  FROM public.guest_assistant_usage AS u
  WHERE u.user_id = v_guest;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'other guest must not read usage rows, got %', v_n;
  END IF;

  RAISE NOTICE 'ok guest assistant daily cap and usage RLS';
END;
$smoke$;

ROLLBACK;

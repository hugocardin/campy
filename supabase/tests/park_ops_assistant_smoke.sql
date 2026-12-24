-- Owner assistant daily cap smoke (#90 slice 2).
-- Unauthorized callers cannot claim a message. The owner can claim until the
-- cap, then the next claim is refused. Clients cannot insert usage rows.
-- Run via npm run test:sql-smoke. Do not run against shared Supabase.

BEGIN;

DO $smoke$
DECLARE
  v_owner uuid := 'a0902001-0000-4000-8000-000000000001';
  v_other uuid := 'a0902001-0000-4000-8000-000000000002';
  v_guest uuid := 'a0902001-0000-4000-8000-000000000003';
  v_park uuid := 'a0902001-0000-4000-8000-000000000010';
  v_owner_role_id integer;
  v_user_role_id integer;
  owner_jwt text;
  other_jwt text;
  guest_jwt text;
  v_claim jsonb;
  v_usage uuid;
  v_n integer;
  v_model text;
BEGIN
  SELECT ur.id INTO v_owner_role_id FROM public.user_roles AS ur WHERE ur.code = 'owner';
  SELECT ur.id INTO v_user_role_id FROM public.user_roles AS ur WHERE ur.code = 'user';
  IF v_owner_role_id IS NULL OR v_user_role_id IS NULL THEN
    RAISE EXCEPTION 'user_roles missing owner/user';
  END IF;

  INSERT INTO auth.users (id, email) VALUES
    (v_owner, 'assistant-smoke-owner@example.com'),
    (v_other, 'assistant-smoke-other@example.com'),
    (v_guest, 'assistant-smoke-guest@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_owner, v_owner_role_id, 'Assistant Smoke Owner', 'assistant-smoke-owner@example.com'),
    (v_other, v_owner_role_id, 'Assistant Smoke Other', 'assistant-smoke-other@example.com'),
    (v_guest, v_user_role_id, 'Assistant Smoke Guest', 'assistant-smoke-guest@example.com')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        deleted_at = NULL;

  INSERT INTO public.campgrounds (
    id, owner_id, name, city, province, country, location, active,
    currency, commission_type_id, commission_value
  ) VALUES (
    v_park, v_owner, 'Assistant Smoke Park', 'Squamish', 'BC', 'CA',
    public.ST_SetSRID(public.ST_MakePoint(-123.16, 49.71), 4326)::public.geography,
    true, 'CAD', 1, 0
  )
  ON CONFLICT (id) DO UPDATE SET owner_id = EXCLUDED.owner_id;

  owner_jwt := json_build_object('sub', v_owner::text, 'role', 'authenticated')::text;
  other_jwt := json_build_object('sub', v_other::text, 'role', 'authenticated')::text;
  guest_jwt := json_build_object('sub', v_guest::text, 'role', 'authenticated')::text;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);
  BEGIN
    PERFORM public.claim_park_ops_assistant_message(v_park, 2);
    RAISE EXCEPTION 'guest claim must be rejected';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      IF SQLSTATE <> '42501' THEN
        RAISE;
      END IF;
  END;

  PERFORM set_config('request.jwt.claims', other_jwt, true);
  BEGIN
    PERFORM public.claim_park_ops_assistant_message(v_park, 2);
    RAISE EXCEPTION 'other owner claim must be rejected';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
    WHEN OTHERS THEN
      IF SQLSTATE <> '42501' THEN
        RAISE;
      END IF;
  END;

  PERFORM set_config('request.jwt.claims', owner_jwt, true);
  v_claim := public.claim_park_ops_assistant_message(v_park, 2);
  IF coalesce((v_claim->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'first owner claim want ok, got %', v_claim;
  END IF;
  v_usage := (v_claim->>'usage_id')::uuid;
  PERFORM public.record_park_ops_assistant_usage(
    v_usage, 'grok-4.7', 11, 5, 16, 42
  );
  BEGIN
    PERFORM public.record_park_ops_assistant_usage(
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
  v_claim := public.claim_park_ops_assistant_message(v_park, 2);
  IF coalesce((v_claim->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'second owner claim want ok, got %', v_claim;
  END IF;
  v_claim := public.claim_park_ops_assistant_message(v_park, 2);
  IF coalesce((v_claim->>'ok')::boolean, true) IS NOT FALSE
     OR v_claim->>'reason' IS DISTINCT FROM 'daily_cap' THEN
    RAISE EXCEPTION 'third owner claim want daily_cap, got %', v_claim;
  END IF;

  BEGIN
    INSERT INTO public.park_ops_assistant_usage (user_id, campground_id)
    VALUES (v_owner, v_park);
    RAISE EXCEPTION 'client insert of usage must be denied';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;

  SELECT count(*) INTO v_n
  FROM public.park_ops_assistant_usage AS u
  WHERE u.user_id = v_owner
    AND u.campground_id = v_park;
  IF v_n IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'owner should read own usage rows, got %', v_n;
  END IF;

  SELECT u.model INTO v_model
  FROM public.park_ops_assistant_usage AS u
  WHERE u.id = v_usage;
  IF v_model IS DISTINCT FROM 'grok-4.7' THEN
    RAISE EXCEPTION 'owner usage record want model grok-4.7, got %', v_model;
  END IF;

  PERFORM set_config('request.jwt.claims', other_jwt, true);
  SELECT count(*) INTO v_n
  FROM public.park_ops_assistant_usage AS u
  WHERE u.campground_id = v_park;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'other owner must not read usage rows, got %', v_n;
  END IF;

  RAISE NOTICE 'ok assistant daily cap and usage RLS';
END;
$smoke$;

ROLLBACK;

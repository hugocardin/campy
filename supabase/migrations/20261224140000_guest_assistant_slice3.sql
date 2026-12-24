-- Issue 90 slice 3: per-user daily message cap and usage log for the
-- guest booking assistant. Tools still call existing session-scoped search,
-- quote, availability, and pending-hold RPCs. Leave the issue open.
-- Apply this file only after merge. Do not apply to shared/live Supabase
-- from this PR. Timestamp sits after 20261224130000_seasonal_camping_slice2.sql.

BEGIN;

CREATE TABLE IF NOT EXISTS public.guest_assistant_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  model text,
  prompt_tokens integer,
  completion_tokens integer,
  total_tokens integer,
  cost_in_usd_ticks bigint,
  CONSTRAINT guest_assistant_usage_model_chk
    CHECK (
      model IS NULL
      OR (
        model = btrim(model)
        AND char_length(model) BETWEEN 1 AND 120
        AND model !~ '[[:cntrl:]]'::text
      )
    ),
  CONSTRAINT guest_assistant_usage_tokens_chk
    CHECK (
      (prompt_tokens IS NULL OR prompt_tokens >= 0)
      AND (completion_tokens IS NULL OR completion_tokens >= 0)
      AND (total_tokens IS NULL OR total_tokens >= 0)
      AND (cost_in_usd_ticks IS NULL OR cost_in_usd_ticks >= 0)
    )
);

CREATE INDEX IF NOT EXISTS guest_assistant_usage_user_created_idx
  ON public.guest_assistant_usage (user_id, created_at DESC);

COMMENT ON TABLE public.guest_assistant_usage IS
  'Guest assistant message claims and token usage (#90 slice 3). '
  'Inserted only by claim_guest_assistant_message. '
  'Daily cap counts rows for the signed-in user on the current UTC day.';

ALTER TABLE public.guest_assistant_usage ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS guest_assistant_usage_select_own
  ON public.guest_assistant_usage;
CREATE POLICY guest_assistant_usage_select_own
  ON public.guest_assistant_usage
  FOR SELECT TO authenticated
  USING (
    (SELECT public._campy_caller_is_live())
    AND user_id = (SELECT auth.uid())
  );

REVOKE ALL ON TABLE public.guest_assistant_usage FROM PUBLIC;
REVOKE ALL ON TABLE public.guest_assistant_usage FROM anon;
REVOKE ALL ON TABLE public.guest_assistant_usage FROM authenticated;
GRANT SELECT ON TABLE public.guest_assistant_usage TO authenticated;

CREATE OR REPLACE FUNCTION public.claim_guest_assistant_message(
  p_daily_cap integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_used integer;
  v_id uuid;
  v_day_start timestamptz;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'guest session required'
      USING ERRCODE = '42501';
  END IF;

  IF p_daily_cap IS NULL OR p_daily_cap < 1 OR p_daily_cap > 500 THEN
    RAISE EXCEPTION 'invalid daily cap'
      USING ERRCODE = '22023';
  END IF;

  -- Serialize claims for this user so two tabs cannot both pass the cap.
  PERFORM pg_advisory_xact_lock(
    hashtextextended(v_uid::text, 903)
  );

  v_day_start := date_trunc('day', timezone('utc', now())) AT TIME ZONE 'utc';

  SELECT count(*)::integer INTO v_used
  FROM public.guest_assistant_usage AS u
  WHERE u.user_id = v_uid
    AND u.created_at >= v_day_start;

  IF v_used >= p_daily_cap THEN
    RETURN jsonb_build_object(
      'ok', false,
      'reason', 'daily_cap',
      'used', v_used,
      'cap', p_daily_cap
    );
  END IF;

  INSERT INTO public.guest_assistant_usage (user_id)
  VALUES (v_uid)
  RETURNING id INTO v_id;

  RETURN jsonb_build_object(
    'ok', true,
    'usage_id', v_id,
    'used', v_used + 1,
    'cap', p_daily_cap
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_guest_assistant_message(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_guest_assistant_message(integer) FROM anon;
GRANT EXECUTE ON FUNCTION public.claim_guest_assistant_message(integer)
  TO authenticated;

COMMENT ON FUNCTION public.claim_guest_assistant_message(integer) IS
  'Claim one guest-assistant message for the signed-in live user (#90 slice 3). '
  'Counts the caller''s UTC-day rows and refuses when used >= p_daily_cap.';

CREATE OR REPLACE FUNCTION public.record_guest_assistant_usage(
  p_usage_id uuid,
  p_model text,
  p_prompt_tokens integer,
  p_completion_tokens integer,
  p_total_tokens integer,
  p_cost_in_usd_ticks bigint
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'guest session required'
      USING ERRCODE = '42501';
  END IF;

  IF (p_prompt_tokens IS NOT NULL AND p_prompt_tokens < 0)
     OR (p_completion_tokens IS NOT NULL AND p_completion_tokens < 0)
     OR (p_total_tokens IS NOT NULL AND p_total_tokens < 0)
     OR (p_cost_in_usd_ticks IS NOT NULL AND p_cost_in_usd_ticks < 0) THEN
    RAISE EXCEPTION 'invalid usage values'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.guest_assistant_usage AS u
  SET
    model = NULLIF(btrim(p_model), ''),
    prompt_tokens = p_prompt_tokens,
    completion_tokens = p_completion_tokens,
    total_tokens = p_total_tokens,
    cost_in_usd_ticks = p_cost_in_usd_ticks
  WHERE u.id = p_usage_id
    AND u.user_id = v_uid
    AND u.model IS NULL
    AND u.total_tokens IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'usage row not found'
      USING ERRCODE = 'P0002';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.record_guest_assistant_usage(uuid, text, integer, integer, integer, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_guest_assistant_usage(uuid, text, integer, integer, integer, bigint) FROM anon;
GRANT EXECUTE ON FUNCTION public.record_guest_assistant_usage(uuid, text, integer, integer, integer, bigint)
  TO authenticated;

COMMENT ON FUNCTION public.record_guest_assistant_usage(uuid, text, integer, integer, integer, bigint) IS
  'Record token usage for a claimed guest-assistant message (#90 slice 3). '
  'The caller may update only their own usage row.';

COMMIT;

-- Issue 90 slice 2: per-user daily message cap and usage log for the
-- owner/admin bulk-edit assistant. Writes still go through the slice 1
-- preview/apply RPCs. Leave the issue open. Apply this file only after merge.
-- Do not apply to shared/live Supabase from this PR.
-- Timestamp sits after 20261224090000_park_ops_bulk_rpcs_slice1.sql.

BEGIN;

CREATE TABLE IF NOT EXISTS public.park_ops_assistant_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles (id) ON DELETE RESTRICT,
  campground_id uuid NOT NULL REFERENCES public.campgrounds (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  model text,
  prompt_tokens integer,
  completion_tokens integer,
  total_tokens integer,
  cost_in_usd_ticks bigint,
  CONSTRAINT park_ops_assistant_usage_model_chk
    CHECK (
      model IS NULL
      OR (
        model = btrim(model)
        AND char_length(model) BETWEEN 1 AND 120
        AND model !~ '[[:cntrl:]]'::text
      )
    ),
  CONSTRAINT park_ops_assistant_usage_tokens_chk
    CHECK (
      (prompt_tokens IS NULL OR prompt_tokens >= 0)
      AND (completion_tokens IS NULL OR completion_tokens >= 0)
      AND (total_tokens IS NULL OR total_tokens >= 0)
      AND (cost_in_usd_ticks IS NULL OR cost_in_usd_ticks >= 0)
    )
);

CREATE INDEX IF NOT EXISTS park_ops_assistant_usage_user_created_idx
  ON public.park_ops_assistant_usage (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS park_ops_assistant_usage_campground_idx
  ON public.park_ops_assistant_usage (campground_id);

COMMENT ON TABLE public.park_ops_assistant_usage IS
  'Owner/admin assistant message claims and token usage (#90 slice 2). '
  'Inserted only by claim_park_ops_assistant_message. '
  'Daily cap counts rows for the signed-in user on the current UTC day.';

ALTER TABLE public.park_ops_assistant_usage ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS park_ops_assistant_usage_select_own
  ON public.park_ops_assistant_usage;
CREATE POLICY park_ops_assistant_usage_select_own
  ON public.park_ops_assistant_usage
  FOR SELECT TO authenticated
  USING (
    (SELECT public._campy_caller_is_live())
    AND user_id = (SELECT auth.uid())
  );

REVOKE ALL ON TABLE public.park_ops_assistant_usage FROM PUBLIC;
REVOKE ALL ON TABLE public.park_ops_assistant_usage FROM anon;
REVOKE ALL ON TABLE public.park_ops_assistant_usage FROM authenticated;
GRANT SELECT ON TABLE public.park_ops_assistant_usage TO authenticated;

CREATE OR REPLACE FUNCTION public.claim_park_ops_assistant_message(
  p_campground_id uuid,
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
  PERFORM public._campy_require_managed_campground(p_campground_id);

  IF p_daily_cap IS NULL OR p_daily_cap < 1 OR p_daily_cap > 500 THEN
    RAISE EXCEPTION 'invalid daily cap'
      USING ERRCODE = '22023';
  END IF;

  -- Serialize claims for this user so two tabs cannot both pass the cap.
  PERFORM pg_advisory_xact_lock(
    hashtextextended(v_uid::text, 90)
  );

  v_day_start := date_trunc('day', timezone('utc', now())) AT TIME ZONE 'utc';

  SELECT count(*)::integer INTO v_used
  FROM public.park_ops_assistant_usage AS u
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

  INSERT INTO public.park_ops_assistant_usage (user_id, campground_id)
  VALUES (v_uid, p_campground_id)
  RETURNING id INTO v_id;

  RETURN jsonb_build_object(
    'ok', true,
    'usage_id', v_id,
    'used', v_used + 1,
    'cap', p_daily_cap
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_park_ops_assistant_message(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_park_ops_assistant_message(uuid, integer) FROM anon;
GRANT EXECUTE ON FUNCTION public.claim_park_ops_assistant_message(uuid, integer)
  TO authenticated;

COMMENT ON FUNCTION public.claim_park_ops_assistant_message(uuid, integer) IS
  'Claim one owner-assistant message for the signed-in park manager (#90 slice 2). '
  'Counts the caller''s UTC-day rows and refuses when used >= p_daily_cap.';

CREATE OR REPLACE FUNCTION public.record_park_ops_assistant_usage(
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
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  IF (p_prompt_tokens IS NOT NULL AND p_prompt_tokens < 0)
     OR (p_completion_tokens IS NOT NULL AND p_completion_tokens < 0)
     OR (p_total_tokens IS NOT NULL AND p_total_tokens < 0)
     OR (p_cost_in_usd_ticks IS NOT NULL AND p_cost_in_usd_ticks < 0) THEN
    RAISE EXCEPTION 'invalid usage values'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.park_ops_assistant_usage AS u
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

REVOKE ALL ON FUNCTION public.record_park_ops_assistant_usage(uuid, text, integer, integer, integer, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_park_ops_assistant_usage(uuid, text, integer, integer, integer, bigint) FROM anon;
GRANT EXECUTE ON FUNCTION public.record_park_ops_assistant_usage(uuid, text, integer, integer, integer, bigint)
  TO authenticated;

COMMENT ON FUNCTION public.record_park_ops_assistant_usage(uuid, text, integer, integer, integer, bigint) IS
  'Record token usage for a claimed owner-assistant message (#90 slice 2). '
  'The caller may update only their own usage row.';

COMMIT;

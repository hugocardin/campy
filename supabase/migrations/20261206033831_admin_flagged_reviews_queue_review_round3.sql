-- L2.4 #117 round-3 (do not edit 31723 / 32647 / 33358).
-- 1) my_flagged_review_ids: omit dismissed only when re-flag can succeed
-- 2) flag_campground_review reopen: SET is_owner_flag = EXCLUDED.is_owner_flag

BEGIN;

-- ---------------------------------------------------------------------------
-- Guest "already flagged" set: match reopen rules (no doomed flag button)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.my_flagged_review_ids(p_campground_id uuid)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT f.review_id
  FROM public.campground_review_flags AS f
  INNER JOIN public.campground_reviews AS r ON r.id = f.review_id
  WHERE f.reporter_id = (SELECT auth.uid())
    AND p_campground_id IS NOT NULL
    AND r.campground_id = p_campground_id
    AND NOT (
      f.status = 'dismissed'
      AND r.edited_at IS NOT NULL
      AND r.edited_at > f.created_at
    );
$$;

COMMENT ON FUNCTION public.my_flagged_review_ids(uuid) IS
  'Review ids the caller has flagged at a park. Omits dismissed only when '
  'campground_reviews.edited_at > flag.created_at so the guest UI can re-flag '
  'after an edit; otherwise keeps dismissed so the button stays off (#103/#117). '
  'Requires non-null park id.';

-- ---------------------------------------------------------------------------
-- Reopen dismissed: also refresh is_owner_flag from EXCLUDED (trigger stamp)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.flag_campground_review(
  p_review_id uuid,
  p_reason text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
  v_status text;
BEGIN
  IF NOT public._campy_write_caller_allowed() THEN
    RAISE EXCEPTION 'flag_campground_review not allowed'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.campground_review_flags (review_id, reason)
  VALUES (p_review_id, p_reason)
  ON CONFLICT (review_id, reporter_id) DO UPDATE
  SET
    status = 'open',
    reason = EXCLUDED.reason,
    is_owner_flag = EXCLUDED.is_owner_flag,
    created_at = now()
  WHERE public.campground_review_flags.status = 'dismissed'
    AND EXISTS (
      SELECT 1
      FROM public.campground_reviews AS r
      WHERE r.id = EXCLUDED.review_id
        AND r.edited_at IS NOT NULL
        AND r.edited_at > public.campground_review_flags.created_at
    )
  RETURNING id INTO v_id;

  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;

  SELECT f.id, f.status
    INTO v_id, v_status
  FROM public.campground_review_flags AS f
  WHERE f.review_id = p_review_id
    AND f.reporter_id = (SELECT auth.uid());

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'flag_campground_review failed'
      USING ERRCODE = 'P0001';
  END IF;

  -- Dismissed but review not edited since the flag → refuse (unified DETAIL).
  IF v_status = 'dismissed' THEN
    RAISE EXCEPTION 'flag_campground_review review not flaggable'
      USING ERRCODE = 'U0005',
            DETAIL = 'not_flaggable';
  END IF;

  -- open / actioned: treat as success (idempotent).
  RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.flag_campground_review(uuid, text) IS
  'Insert a review flag for the caller (#103/#115/#117). SECURITY DEFINER. '
  'ON CONFLICT reopens dismissed only when campground_reviews.edited_at > '
  'flag.created_at (post-edit re-report), copying reason + is_owner_flag from '
  'EXCLUDED. Open/actioned return existing id; dismissed without a later edit '
  'raises not_flaggable.';

COMMIT;

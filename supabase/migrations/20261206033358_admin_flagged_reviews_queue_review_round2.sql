-- L2.4 #117 round-2 (do not edit 31723 / 32647).
-- 1) list_open_flagged_campground_reviews: ORDER BY on final SELECT before LIMIT
-- 2) my_flagged_review_ids: omit dismissed (UI can show flag again)
-- 3) flag_campground_review: reopen dismissed only when review edited after flag

BEGIN;

-- ---------------------------------------------------------------------------
-- List: stable order on the capped result set
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_open_flagged_campground_reviews(
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  review_id uuid,
  campground_id uuid,
  campground_name text,
  rating smallint,
  body text,
  author_display_name text,
  review_created_at timestamptz,
  hidden_at timestamptz,
  flag_count integer,
  has_owner_flag boolean,
  latest_flag_at timestamptz,
  flags jsonb,
  has_more boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := 50;
BEGIN
  IF NOT public.is_support_admin() THEN
    RAISE EXCEPTION 'list_open_flagged_campground_reviews permission denied'
      USING ERRCODE = '42501';
  END IF;

  IF p_limit IS NOT NULL THEN
    IF p_limit < 1 OR p_limit > 100 THEN
      RAISE EXCEPTION 'list_open_flagged_campground_reviews p_limit out of range'
        USING ERRCODE = '22023';
    END IF;
    v_limit := p_limit;
  END IF;

  RETURN QUERY
  WITH grouped AS (
    SELECT
      r.id AS review_id,
      r.campground_id,
      c.name AS campground_name,
      r.rating,
      r.body,
      r.author_display_name,
      r.created_at AS review_created_at,
      r.hidden_at,
      COUNT(f.id)::integer AS flag_count,
      BOOL_OR(f.is_owner_flag) AS has_owner_flag,
      MAX(f.created_at) AS latest_flag_at,
      COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'id', f.id,
            'reason', f.reason,
            'isOwnerFlag', f.is_owner_flag,
            'createdAt', f.created_at
          )
          ORDER BY f.is_owner_flag DESC, f.created_at DESC
        ),
        '[]'::jsonb
      ) AS flags
    FROM public.campground_review_flags AS f
    INNER JOIN public.campground_reviews AS r ON r.id = f.review_id
    INNER JOIN public.campgrounds AS c ON c.id = r.campground_id
    WHERE f.status = 'open'
    GROUP BY
      r.id,
      r.campground_id,
      c.name,
      r.rating,
      r.body,
      r.author_display_name,
      r.created_at,
      r.hidden_at
  ),
  counted AS (
    SELECT COUNT(*)::integer AS total FROM grouped
  )
  SELECT
    g.review_id,
    g.campground_id,
    g.campground_name,
    g.rating,
    g.body,
    g.author_display_name,
    g.review_created_at,
    g.hidden_at,
    g.flag_count,
    g.has_owner_flag,
    g.latest_flag_at,
    g.flags,
    (c.total > v_limit) AS has_more
  FROM grouped AS g
  CROSS JOIN counted AS c
  ORDER BY g.has_owner_flag DESC, g.latest_flag_at DESC, g.review_id
  LIMIT v_limit;
END;
$$;

COMMENT ON FUNCTION public.list_open_flagged_campground_reviews(integer) IS
  'Support admin queue: open flags grouped by review, owner flags first; '
  'hard-capped (default 50, max 100) with has_more. Final SELECT ORDER BY '
  'before LIMIT (#103/L2.4/#117).';

-- ---------------------------------------------------------------------------
-- Guest "already flagged" set: omit dismissed so UI can offer re-flag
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
    AND f.status <> 'dismissed';
$$;

COMMENT ON FUNCTION public.my_flagged_review_ids(uuid) IS
  'Review ids the caller has flagged at a park, excluding dismissed so the '
  'guest UI can re-flag after dismiss (#103/#117). Requires non-null park id.';

-- ---------------------------------------------------------------------------
-- Reopen dismissed only after the review content was edited post-flag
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
  'flag.created_at (post-edit re-report). Open/actioned return existing id; '
  'dismissed without a later edit raises not_flaggable.';

COMMIT;

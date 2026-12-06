-- #122 review-fix on guest context behind owner hide.
-- Merge order: #119 (includes #122) → #120 (probe). Hide/unhide owned by #119
-- (round6: elevated unhide dismisses actioned reports; owner unhide scoped
-- reopen). created_at <= hidden_at + open owner_hide_audit gates context.
-- Does NOT redefine set_campground_review_hidden.
-- Supersedes list body from 20261206040945 (exact live stamp still recorded).
-- Rank partition fixed in 20261206042231 (open rows no longer steal context ranks).

BEGIN;

COMMENT ON TABLE public.campground_review_flags IS
  'Guest/owner reports + owner-hide audit rows on campground reviews '
  '(#103/#115/#117/#119). One report per reporter per review (partial unique '
  'on source=report); owner_hide_audit rows append across hide cycles. Support '
  'queue list_open_flagged_campground_reviews returns actioned source=report '
  'flags with created_at <= review.hidden_at (capped) when the review is '
  'hidden AND an open owner_hide_audit exists (#103/#122). Current-hide '
  'best-effort under #119 scoped unhide; actioned_at parked on #103.';

COMMENT ON COLUMN public.campground_review_flags.status IS
  'open | dismissed | actioned. Hide marks open → actioned. Queue lists open '
  'flags for actions; when hidden with an open owner_hide_audit, also surfaces '
  'up to 20 newest actioned source=report rows with created_at <= hidden_at '
  'as read-only context (#103/#122).';

DROP FUNCTION IF EXISTS public.list_open_flagged_campground_reviews(integer);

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
  context_flag_count integer,
  has_more boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := 50;
  v_context_cap integer := 20;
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
  WITH open_reviews AS (
    SELECT DISTINCT f.review_id
    FROM public.campground_review_flags AS f
    WHERE f.status = 'open'
  ),
  eligible AS (
    SELECT
      r.id AS review_id,
      r.campground_id,
      c.name AS campground_name,
      r.rating,
      r.body,
      r.author_display_name,
      r.created_at AS review_created_at,
      r.hidden_at,
      f.id AS flag_id,
      f.reason,
      f.is_owner_flag,
      f.created_at AS flag_created_at,
      f.status AS flag_status,
      f.source AS flag_source
    FROM open_reviews AS o
    INNER JOIN public.campground_reviews AS r ON r.id = o.review_id
    INNER JOIN public.campgrounds AS c ON c.id = r.campground_id
    INNER JOIN public.campground_review_flags AS f
      ON f.review_id = r.id
     AND (
       f.status = 'open'
       OR (
         f.status = 'actioned'
         AND f.source = 'report'
         AND r.hidden_at IS NOT NULL
         AND f.created_at <= r.hidden_at
         AND EXISTS (
           SELECT 1
           FROM public.campground_review_flags AS a
           WHERE a.review_id = r.id
             AND a.source = 'owner_hide_audit'
             AND a.status = 'open'
         )
       )
     )
  ),
  ranked AS (
    SELECT
      e.*,
      CASE
        WHEN e.flag_status = 'actioned' THEN
          row_number() OVER (
            PARTITION BY e.review_id
            ORDER BY e.flag_created_at DESC, e.flag_id DESC
          )
        ELSE 0
      END AS actioned_rank,
      COUNT(*) FILTER (WHERE e.flag_status = 'actioned')
        OVER (PARTITION BY e.review_id) AS context_total
    FROM eligible AS e
  ),
  capped AS (
    SELECT *
    FROM ranked AS r
    WHERE r.flag_status = 'open'
       OR r.actioned_rank <= v_context_cap
  ),
  grouped AS (
    SELECT
      c.review_id,
      c.campground_id,
      c.campground_name,
      c.rating,
      c.body,
      c.author_display_name,
      c.review_created_at,
      c.hidden_at,
      COUNT(*) FILTER (WHERE c.flag_status = 'open')::integer AS flag_count,
      COALESCE(
        BOOL_OR(c.flag_status = 'open' AND c.is_owner_flag),
        false
      ) AS has_owner_flag,
      MAX(c.flag_created_at) FILTER (WHERE c.flag_status = 'open')
        AS latest_flag_at,
      COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'id', c.flag_id,
            'reason', c.reason,
            'isOwnerFlag', c.is_owner_flag,
            'createdAt', c.flag_created_at,
            'status', c.flag_status,
            'source', c.flag_source
          )
          ORDER BY
            (c.flag_status = 'open') DESC,
            c.is_owner_flag DESC,
            c.flag_created_at DESC
        ),
        '[]'::jsonb
      ) AS flags,
      COALESCE(MAX(c.context_total), 0)::integer AS context_flag_count
    FROM capped AS c
    GROUP BY
      c.review_id,
      c.campground_id,
      c.campground_name,
      c.rating,
      c.body,
      c.author_display_name,
      c.review_created_at,
      c.hidden_at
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
    g.context_flag_count,
    (c.total > v_limit) AS has_more
  FROM grouped AS g
  CROSS JOIN counted AS c
  ORDER BY g.has_owner_flag DESC, g.latest_flag_at DESC, g.review_id
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.list_open_flagged_campground_reviews(integer)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_open_flagged_campground_reviews(integer)
  FROM anon;
GRANT EXECUTE ON FUNCTION public.list_open_flagged_campground_reviews(integer)
  TO authenticated;

COMMENT ON FUNCTION public.list_open_flagged_campground_reviews(integer) IS
  'Support admin queue: reviews with open flags, owner open flags first; '
  'hard-capped (default 50, max 100) with has_more. When a review is hidden '
  'and has an open owner_hide_audit, flags JSON also includes up to 20 newest '
  'actioned source=report rows with created_at <= hidden_at (context_flag_count '
  '= uncapped total). Merge #119 (includes #122) → #120 (probe). Does not redefine '
  'set_campground_review_hidden (#103/#119/#122).';

COMMIT;

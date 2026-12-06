-- #103 leftover from #117: show guest report flags actioned by the current
-- hide as read-only context on the support queue.
-- Stacks on #119 / 20261206040854 (source + append owner_hide_audit).
-- Does NOT redefine set_campground_review_hidden (keep append; no UNIQUE upsert).
-- Merge order #119 (includes #122) → #120 (probe). Current-hide context is best-effort under
-- #119 scoped owner unhide; exact attribution (actioned_at) parked on #103.
-- Superseded list body: 20261206041901 (+ later rank fix).

BEGIN;

COMMENT ON TABLE public.campground_review_flags IS
  'Guest/owner reports + owner-hide audit rows on campground reviews '
  '(#103/#115/#117/#119). One report per reporter per review (partial unique '
  'on source=report); owner_hide_audit rows append across hide cycles. Support '
  'queue list_open_flagged_campground_reviews also returns actioned '
  'source=report flags with created_at <= review.hidden_at as read-only '
  'context behind an open hide audit (#103 guest-flags-behind-hide). Keep '
  'that context join if hide/history schema evolves — do not drop actioned '
  'report rows the queue still surfaces.';

COMMENT ON COLUMN public.campground_review_flags.status IS
  'open | dismissed | actioned. Hide marks open → actioned. Queue lists open '
  'flags for actions; when the review is hidden, also surfaces actioned '
  'source=report rows with created_at <= hidden_at as read-only guest '
  'context (#103).';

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
  WITH open_reviews AS (
    SELECT DISTINCT f.review_id
    FROM public.campground_review_flags AS f
    WHERE f.status = 'open'
  ),
  grouped AS (
    SELECT
      r.id AS review_id,
      r.campground_id,
      c.name AS campground_name,
      r.rating,
      r.body,
      r.author_display_name,
      r.created_at AS review_created_at,
      r.hidden_at,
      COUNT(f.id) FILTER (WHERE f.status = 'open')::integer AS flag_count,
      COALESCE(
        BOOL_OR(f.status = 'open' AND f.is_owner_flag),
        false
      ) AS has_owner_flag,
      MAX(f.created_at) FILTER (WHERE f.status = 'open') AS latest_flag_at,
      COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'id', f.id,
            'reason', f.reason,
            'isOwnerFlag', f.is_owner_flag,
            'createdAt', f.created_at,
            'status', f.status,
            'source', f.source
          )
          ORDER BY
            (f.status = 'open') DESC,
            f.is_owner_flag DESC,
            f.created_at DESC
        ),
        '[]'::jsonb
      ) AS flags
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
       )
     )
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
  'Support admin queue: reviews with open flags, owner open flags first; '
  'hard-capped (default 50, max 100) with has_more. Flags JSON includes open '
  'rows plus, when the review is hidden, actioned source=report rows with '
  'created_at <= hidden_at as read-only guest context behind an owner hide '
  '(#103/#117/#119). flag_count / has_owner_flag / latest_flag_at stay '
  'open-only. Does not redefine set_campground_review_hidden (append audits '
  'from 20261206040854).';

COMMIT;

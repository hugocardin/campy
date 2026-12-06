-- #103 edit UI: return own review rows in one round-trip (no user_id grant).
-- Requires p_campground_id (park detail page). Prefer over my_campground_review_ids.

BEGIN;

CREATE OR REPLACE FUNCTION public.my_campground_reviews(p_campground_id uuid)
RETURNS TABLE (
  id uuid,
  campground_id uuid,
  rating smallint,
  body text,
  author_display_name text,
  created_at timestamptz,
  updated_at timestamptz,
  edited_at timestamptz,
  booking_confirmed boolean,
  hidden_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    r.id,
    r.campground_id,
    r.rating,
    r.body,
    r.author_display_name,
    r.created_at,
    r.updated_at,
    r.edited_at,
    r.booking_confirmed,
    r.hidden_at
  FROM public.campground_reviews AS r
  WHERE r.user_id = (SELECT auth.uid())
    AND p_campground_id IS NOT NULL
    AND r.campground_id = p_campground_id
  ORDER BY r.created_at DESC;
$$;

REVOKE ALL ON FUNCTION public.my_campground_reviews(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.my_campground_reviews(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.my_campground_reviews(uuid) TO authenticated;

COMMENT ON FUNCTION public.my_campground_reviews(uuid) IS
  'Own reviews for a park (edit UI). SECURITY DEFINER so authenticated SELECT '
  'need not grant user_id (#103). Requires non-null p_campground_id.';

COMMENT ON FUNCTION public.my_campground_review_ids(uuid) IS
  'Deprecated for edit UI — prefer my_campground_reviews(uuid). Still returns '
  'own review ids (SECURITY DEFINER).';

COMMIT;

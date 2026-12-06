-- #103 leftover: keyset pagination for the public campground review list.
-- Extends campground_reviews_campground_public_idx with id DESC and adds
-- list_public_campground_reviews (SECURITY INVOKER — RLS still applies).

BEGIN;

-- Keyset on (created_at DESC, id DESC) under the public visibility predicate.
DROP INDEX IF EXISTS public.campground_reviews_campground_public_idx;

CREATE INDEX campground_reviews_campground_public_idx
  ON public.campground_reviews (campground_id, created_at DESC, id DESC)
  WHERE hidden_at IS NULL AND booking_confirmed;

COMMENT ON INDEX public.campground_reviews_campground_public_idx IS
  'Public list/stats + keyset page (created_at, id) per park (#102/#103).';

CREATE OR REPLACE FUNCTION public.list_public_campground_reviews(
  p_campground_id uuid,
  p_limit integer DEFAULT 50,
  p_after_created_at timestamptz DEFAULT NULL,
  p_after_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  campground_id uuid,
  rating smallint,
  body text,
  author_display_name text,
  created_at timestamptz,
  updated_at timestamptz,
  edited_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_limit integer;
BEGIN
  IF p_campground_id IS NULL THEN
    RAISE EXCEPTION 'p_campground_id is required'
      USING ERRCODE = '22023';
  END IF;

  IF (p_after_created_at IS NULL) IS DISTINCT FROM (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'p_after_created_at and p_after_id must both be null or both set'
      USING ERRCODE = '22023';
  END IF;

  -- Cap at 51 so callers can request page_size+1 to detect hasMore.
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 51);

  RETURN QUERY
  SELECT
    r.id,
    r.campground_id,
    r.rating,
    r.body,
    r.author_display_name,
    r.created_at,
    r.updated_at,
    r.edited_at
  FROM public.campground_reviews AS r
  WHERE r.campground_id = p_campground_id
    AND (
      p_after_created_at IS NULL
      OR r.created_at < p_after_created_at
      OR (
        r.created_at = p_after_created_at
        AND r.id < p_after_id
      )
    )
  ORDER BY r.created_at DESC, r.id DESC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.list_public_campground_reviews(
  uuid, integer, timestamptz, uuid
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_public_campground_reviews(
  uuid, integer, timestamptz, uuid
) TO anon, authenticated;

COMMENT ON FUNCTION public.list_public_campground_reviews(
  uuid, integer, timestamptz, uuid
) IS
  'Public campground reviews newest-first with optional keyset cursor '
  '(created_at, id). SECURITY INVOKER — RLS hides non-public rows. '
  'p_limit 1..51 (page_size+1 for hasMore). Both after_* null or both set. '
  '#103 pagination leftover.';

COMMIT;

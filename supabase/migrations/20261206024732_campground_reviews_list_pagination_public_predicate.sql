-- #114 review: list_public_campground_reviews must filter public rows
-- explicitly (SECURITY INVOKER + OR'd SELECT policies otherwise leak
-- hidden/own/moderator rows into the guest list). Also: row-value keyset,
-- RAISE when p_limit > 51 (no silent clamp). Does not edit 24019.

BEGIN;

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

  -- Keep in sync with CAMPGROUND_REVIEWS_RPC_LIMIT_MAX (page_size + 1).
  -- Fail loud on drift — silent LEAST would hide hasMore forever.
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 51 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 51 (page_size+1)'
      USING ERRCODE = '22023';
  END IF;
  v_limit := p_limit;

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
    -- Public visibility (do not rely on RLS alone — select_own / moderator /
    -- platform_admin OR with select_public and would mix hidden rows in).
    AND r.hidden_at IS NULL
    AND r.booking_confirmed
    AND (
      p_after_created_at IS NULL
      OR (r.created_at, r.id) < (p_after_created_at, p_after_id)
    )
  ORDER BY r.created_at DESC, r.id DESC
  LIMIT v_limit;
END;
$$;

COMMENT ON FUNCTION public.list_public_campground_reviews(
  uuid, integer, timestamptz, uuid
) IS
  'Public campground reviews newest-first with optional keyset cursor '
  '(created_at, id). Explicit hidden_at IS NULL AND booking_confirmed so '
  'authors/mods/admins do not see non-public rows. SECURITY INVOKER. '
  'p_limit 1..51 (raises 22023 outside). Both after_* null or both set. '
  '#103/#114 pagination.';

COMMIT;

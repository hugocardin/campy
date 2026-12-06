-- #103 / #126 follow-up: expose can_hide for moderators without granting
-- elevated_unhide_at SELECT. Mirrors campground_reviews_can_unhide so the
-- owner Hide control can be gated before reason entry.
-- Additive after tip 20261206055211. Leave #103 open.
-- Live stamp: 20261206055950 (MCP apply_migration). Do not rename.

BEGIN;

CREATE OR REPLACE FUNCTION public.campground_reviews_can_hide(p_review_ids uuid[])
RETURNS TABLE (review_id uuid, can_hide boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_elevated boolean;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RETURN;
  END IF;

  IF p_review_ids IS NULL OR cardinality(p_review_ids) = 0 THEN
    RETURN;
  END IF;

  -- Cap batch size (matches first-page review list upper bound).
  IF cardinality(p_review_ids) > 51 THEN
    RAISE EXCEPTION 'campground_reviews_can_hide p_review_ids too long'
      USING ERRCODE = '22023';
  END IF;

  v_elevated := public.is_support_admin();

  RETURN QUERY
  SELECT
    r.id AS review_id,
    (
      v_elevated
      OR r.elevated_unhide_at IS NULL
    ) AS can_hide
  FROM public.campground_reviews AS r
  WHERE r.id = ANY (p_review_ids)
    AND r.hidden_at IS NULL
    AND public.can_moderate_campground_reviews(r.campground_id);
END;
$$;

REVOKE ALL ON FUNCTION public.campground_reviews_can_hide(uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.campground_reviews_can_hide(uuid[]) FROM anon;
GRANT EXECUTE ON FUNCTION public.campground_reviews_can_hide(uuid[])
  TO authenticated;

COMMENT ON FUNCTION public.campground_reviews_can_hide(uuid[]) IS
  'For moderators: whether the caller may hide each visible review '
  '(#103/#126 can_hide pre-signal). Only returns visible rows the caller '
  'may moderate (no existence leak). Elevated (is_support_admin) → any; '
  'owner → only when elevated_unhide_at IS NULL (Hugo L2.4a gate). Does '
  'not expose elevated_unhide_at. Empty when unauthenticated.';

COMMIT;

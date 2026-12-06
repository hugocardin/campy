-- #115: expose can_unhide for moderators without granting hidden_by SELECT
-- (authors must not read moderator uuids). Used to hide/disable Unhide in UI.

BEGIN;

CREATE OR REPLACE FUNCTION public.campground_reviews_can_unhide(p_review_ids uuid[])
RETURNS TABLE (review_id uuid, can_unhide boolean)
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
    RAISE EXCEPTION 'campground_reviews_can_unhide p_review_ids too long'
      USING ERRCODE = '22023';
  END IF;

  v_elevated := public.is_platform_admin()
    OR EXISTS (
      SELECT 1
      FROM public.profiles AS p
      INNER JOIN public.user_roles AS r ON r.id = p.role_id
      WHERE p.id = v_uid
        AND p.deleted_at IS NULL
        AND r.code = 'admin'
    );

  RETURN QUERY
  SELECT
    r.id AS review_id,
    (
      r.hidden_at IS NOT NULL
      AND public.can_moderate_campground_reviews(r.campground_id)
      AND (
        v_elevated
        OR r.hidden_by IS NOT DISTINCT FROM v_uid
      )
    ) AS can_unhide
  FROM public.campground_reviews AS r
  WHERE r.id = ANY (p_review_ids);
END;
$$;

REVOKE ALL ON FUNCTION public.campground_reviews_can_unhide(uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.campground_reviews_can_unhide(uuid[]) FROM anon;
GRANT EXECUTE ON FUNCTION public.campground_reviews_can_unhide(uuid[])
  TO authenticated;

COMMENT ON FUNCTION public.campground_reviews_can_unhide(uuid[]) IS
  'For moderators: whether the caller may unhide each review (#115). '
  'Elevated (admin/platform_admin) → any hidden; owner → only own hides. '
  'Does not expose hidden_by. Empty when unauthenticated.';

COMMIT;

-- #126 review_fix: dismiss stamps elevated_unhide_at only when the review
-- is visible (hidden_at IS NULL) — Hugo keep-visible approval, not
-- "dismiss flags on an already-hidden row". FOR UPDATE on the row lock.
-- Additive after tip 20261206054921. Leave #103 open.
-- Live stamp: 20261206055211 (MCP apply_migration). Do not rename.

BEGIN;

COMMENT ON COLUMN public.campground_reviews.elevated_unhide_at IS
  'Support-admin "keep visible" approval of current content (Hugo L2.4a). '
  'Stamped by elevated unhide and by dismiss_campground_review_flags when '
  'the review is currently visible (hidden_at IS NULL). While non-NULL, any '
  'park owner cannot hide — permanent until guest edit, survives ownership '
  'transfer (per-review, no TTL). Cleared by: guest distinct rating/body '
  'after normalize; or elevated hide (admin reverses approval). Owner hide '
  'only when already NULL. NULL = no gate. Dual-role out of product scope '
  '(#103 L2.4a).';

CREATE OR REPLACE FUNCTION public.dismiss_campground_review_flags(
  p_review_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_hidden_at timestamptz;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'dismiss_campground_review_flags requires live authenticated user'
      USING ERRCODE = '42501';
  END IF;

  IF NOT public.is_support_admin() THEN
    RAISE EXCEPTION 'dismiss_campground_review_flags permission denied'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.hidden_at
    INTO v_hidden_at
  FROM public.campground_reviews AS r
  WHERE r.id = p_review_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'dismiss_campground_review_flags review not found'
      USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.campground_review_flags AS f
  SET status = 'dismissed'
  WHERE f.review_id = p_review_id
    AND f.status = 'open';

  -- Hugo L2.4a: keep-visible approval only when the review is public.
  -- Dismissing flags on an already-hidden row (e.g. owner_hide_audit) must
  -- not stamp — that is not "admin keeps it visible".
  IF v_hidden_at IS NULL THEN
    PERFORM set_config('campy.review_moderate', '1', true);
    UPDATE public.campground_reviews AS r
    SET
      elevated_unhide_at = now(),
      updated_at = now()
    WHERE r.id = p_review_id
      AND r.hidden_at IS NULL;
    PERFORM set_config('campy.review_moderate', '', true);
  END IF;

  RETURN p_review_id;
END;
$$;

COMMENT ON FUNCTION public.dismiss_campground_review_flags(uuid) IS
  'Support admin (admin|platform_admin): open → dismissed for one review '
  '(L2.4 queue). Does not change hidden_at. When the review is visible '
  '(hidden_at IS NULL), stamps elevated_unhide_at (Hugo L2.4a keep-visible '
  'approval; same owner re-hide gate as elevated unhide). Hidden reviews: '
  'flags dismissed only — no stamp. No-op flags when none open.';

COMMIT;

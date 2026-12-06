-- #126 Hugo L2.4a follow-up: admin "keep visible" via dismiss also stamps
-- elevated_unhide_at; elevated hide clears the stamp (reverses approval).
-- Permanence confirmed: forever until guest edit (incl. ownership transfer;
-- no TTL). Additive after 20261206054514. Leave #103 open.
-- Live stamp: 20261206054921 (MCP apply_migration). Do not rename.

BEGIN;

COMMENT ON COLUMN public.campground_reviews.elevated_unhide_at IS
  'Support-admin "keep visible" approval of current content (Hugo L2.4a). '
  'Stamped by elevated unhide (set_campground_review_hidden) and by '
  'dismiss_campground_review_flags. While non-NULL, any park owner cannot '
  'hide — permanent until guest edit, survives ownership transfer (per-review, '
  'no TTL). Cleared by: guest distinct rating/body after normalize; or '
  'elevated hide (admin reverses approval). Owner hide only when already NULL. '
  'NULL = no gate. Dual-role owner+admin out of product scope (#103 L2.4a).';

CREATE OR REPLACE FUNCTION public.set_campground_review_hidden(
  p_review_id uuid,
  p_hide boolean,
  p_reason text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_campground_id uuid;
  v_hidden_at timestamptz;
  v_hidden_by uuid;
  v_hidden_by_role text;
  v_edited_at timestamptz;
  v_elevated_unhide_at timestamptz;
  v_reason text;
  v_caller_elevated boolean;
  v_updated integer;
  v_recent_audits integer;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'set_campground_review_hidden requires live authenticated user'
      USING ERRCODE = '42501';
  END IF;

  IF p_hide IS NULL THEN
    RAISE EXCEPTION 'set_campground_review_hidden p_hide is required'
      USING ERRCODE = '22023';
  END IF;

  SELECT
    r.campground_id,
    r.hidden_at,
    r.hidden_by,
    r.hidden_by_role,
    r.edited_at,
    r.elevated_unhide_at
    INTO
      v_campground_id,
      v_hidden_at,
      v_hidden_by,
      v_hidden_by_role,
      v_edited_at,
      v_elevated_unhide_at
  FROM public.campground_reviews AS r
  WHERE r.id = p_review_id
  FOR UPDATE;

  IF v_campground_id IS NULL THEN
    RAISE EXCEPTION 'set_campground_review_hidden review not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.can_moderate_campground_reviews(v_campground_id) THEN
    RAISE EXCEPTION 'set_campground_review_hidden permission denied'
      USING ERRCODE = '42501';
  END IF;

  v_caller_elevated := public.is_support_admin();

  IF p_hide THEN
    IF v_hidden_at IS NOT NULL THEN
      RETURN p_review_id;
    END IF;

    -- Hugo L2.4a: elevated approval of this content — owners may not hide
    -- again until the guest edits (clears elevated_unhide_at).
    IF NOT v_caller_elevated
       AND v_elevated_unhide_at IS NOT NULL THEN
      RAISE EXCEPTION 'set_campground_review_hidden cannot hide after elevated unhide'
        USING ERRCODE = '42501',
              DETAIL = 'cannot_hide_elevated_unhide';
    END IF;

    v_reason := p_reason;
    IF v_reason IS NOT NULL THEN
      v_reason := replace(v_reason, E'\r\n', E'\n');
      v_reason := replace(v_reason, E'\r', E'\n');
      v_reason := NULLIF(btrim(v_reason, E' \n\t'), '');
    END IF;

    IF v_reason IS NULL THEN
      RAISE EXCEPTION 'set_campground_review_hidden reason required'
        USING ERRCODE = '23502';
    END IF;

    -- Cap audit appends before mutating (same txn rolls back on raise).
    IF NOT v_caller_elevated THEN
      SELECT COUNT(*)::integer
        INTO v_recent_audits
      FROM public.campground_review_flags AS f
      WHERE f.review_id = p_review_id
        AND f.reporter_id = v_uid
        AND f.source = 'owner_hide_audit'
        AND f.created_at > (now() - interval '1 hour');

      IF v_recent_audits >= 5 THEN
        RAISE EXCEPTION 'set_campground_review_hidden owner hide rate limited'
          USING ERRCODE = 'U0006',
                DETAIL = 'hide_rate_limited';
      END IF;
    END IF;

    PERFORM set_config('campy.review_moderate', '1', true);

    UPDATE public.campground_reviews AS r
    SET
      hidden_at = now(),
      hidden_by = v_uid,
      hidden_reason = v_reason,
      hidden_by_role = CASE
        WHEN v_caller_elevated THEN 'elevated'
        ELSE 'owner'
      END,
      -- Elevated hide reverses prior "keep visible" approval (Hugo L2.4a).
      -- Owner hide only succeeds when stamp already NULL.
      elevated_unhide_at = NULL,
      updated_at = now()
    WHERE r.id = p_review_id
      AND r.hidden_at IS NULL;

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated > 0 THEN
      UPDATE public.campground_review_flags AS f
      SET status = 'actioned'
      WHERE f.review_id = p_review_id
        AND f.status = 'open';

      -- Park owner hide: append a new audit row (do not upsert a prior report).
      IF NOT v_caller_elevated THEN
        INSERT INTO public.campground_review_flags (
          review_id,
          reporter_id,
          reason,
          status,
          is_owner_flag,
          source
        )
        VALUES (
          p_review_id,
          v_uid,
          v_reason,
          'open',
          true,
          'owner_hide_audit'
        );
      END IF;
    END IF;

    PERFORM set_config('campy.review_moderate', '', true);
  ELSE
    IF v_hidden_at IS NULL THEN
      RETURN p_review_id;
    END IF;

    -- Non-elevated unhide is uid-based (Hugo V1): only the same person who
    -- hid may unhide an owner-stamped hide — not any current park owner
    -- after ownership transfer / hard-deleted hider. Elevated stamps
    -- (incl. demoted-admin) use a distinct DETAIL.
    IF NOT v_caller_elevated THEN
      IF v_hidden_by_role IS DISTINCT FROM 'owner' THEN
        RAISE EXCEPTION 'set_campground_review_hidden cannot unhide elevated hide'
          USING ERRCODE = '42501',
                DETAIL = 'cannot_unhide_elevated_hide';
      END IF;

      IF v_hidden_by IS DISTINCT FROM v_uid THEN
        RAISE EXCEPTION 'set_campground_review_hidden cannot unhide another moderator hide'
          USING ERRCODE = '42501',
                DETAIL = 'cannot_unhide_others_hide';
      END IF;
    END IF;

    PERFORM set_config('campy.review_moderate', '1', true);

    UPDATE public.campground_reviews AS r
    SET
      hidden_at = NULL,
      hidden_by = NULL,
      hidden_reason = NULL,
      hidden_by_role = NULL,
      -- Elevated unhide approves current content (Hugo L2.4a). Owner unhide
      -- leaves any prior elevated_unhide_at alone.
      elevated_unhide_at = CASE
        WHEN v_caller_elevated THEN now()
        ELSE r.elevated_unhide_at
      END,
      updated_at = now()
    WHERE r.id = p_review_id
      AND r.hidden_at IS NOT NULL;

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated > 0 THEN
      -- Dismiss owner-hide audit(s) for this cycle only.
      UPDATE public.campground_review_flags AS f
      SET status = 'dismissed'
      WHERE f.review_id = p_review_id
        AND f.status = 'open'
        AND f.source = 'owner_hide_audit';

      IF v_caller_elevated THEN
        -- Support admin judged the hide: dismiss actioned reports so a later
        -- owner hide→unhide cycle cannot reopen them onto the queue.
        UPDATE public.campground_review_flags AS f
        SET status = 'dismissed'
        WHERE f.review_id = p_review_id
          AND f.status = 'actioned'
          AND f.source = 'report';
      ELSE
        -- Owner unhide: drop the owner's own prior report (they just
        -- signaled the review is fine).
        UPDATE public.campground_review_flags AS f
        SET status = 'dismissed'
        WHERE f.review_id = p_review_id
          AND f.status = 'actioned'
          AND f.source = 'report'
          AND f.reporter_id = v_uid;

        -- Reopen other reporters' actioned reports filed after the last
        -- edit and at/before this hide (exclude stale pre-edit reports).
        UPDATE public.campground_review_flags AS f
        SET status = 'open'
        WHERE f.review_id = p_review_id
          AND f.status = 'actioned'
          AND f.source = 'report'
          AND f.reporter_id IS DISTINCT FROM v_uid
          AND f.created_at <= v_hidden_at
          AND (
            v_edited_at IS NULL
            OR (
              v_edited_at <= v_hidden_at
              AND f.created_at > v_edited_at
            )
          );
      END IF;
    END IF;

    PERFORM set_config('campy.review_moderate', '', true);
  END IF;

  RETURN p_review_id;
END;
$$;

COMMENT ON FUNCTION public.set_campground_review_hidden(uuid, boolean, text) IS
  'Hide/unhide for park owner / admin / platform_admin (#103/#115/L2.4/#117/#119/#103d/#124/L2.4a). '
  'Hide requires a non-empty reason. Non-elevated unhide is uid-based (V1). '
  'Elevated stamp → cannot_unhide_elevated_hide; other hider → '
  'cannot_unhide_others_hide. Elevated unhide stamps elevated_unhide_at; '
  'elevated hide clears it (reverses keep-visible approval). Non-elevated '
  'hide blocked while stamp set (DETAIL cannot_hide_elevated_unhide) until '
  'guest edits. Preserve hide_rate_limited / scoped reopen / elevated dismiss.';

-- Support dismiss = keep visible → same approval stamp as elevated unhide.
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
  v_exists boolean;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'dismiss_campground_review_flags requires live authenticated user'
      USING ERRCODE = '42501';
  END IF;

  IF NOT public.is_support_admin() THEN
    RAISE EXCEPTION 'dismiss_campground_review_flags permission denied'
      USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.campground_reviews AS r
    WHERE r.id = p_review_id
  )
  INTO v_exists;

  IF NOT v_exists THEN
    RAISE EXCEPTION 'dismiss_campground_review_flags review not found'
      USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.campground_review_flags AS f
  SET status = 'dismissed'
  WHERE f.review_id = p_review_id
    AND f.status = 'open';

  -- Hugo L2.4a: dismissing open flags = keep visible → stamp approval so
  -- park owners cannot hide until the guest edits.
  PERFORM set_config('campy.review_moderate', '1', true);
  UPDATE public.campground_reviews AS r
  SET
    elevated_unhide_at = now(),
    updated_at = now()
  WHERE r.id = p_review_id;
  PERFORM set_config('campy.review_moderate', '', true);

  RETURN p_review_id;
END;
$$;

COMMENT ON FUNCTION public.dismiss_campground_review_flags(uuid) IS
  'Support admin (admin|platform_admin): open → dismissed for one review '
  '(L2.4 queue). Does not change hidden_at. Stamps elevated_unhide_at '
  '(Hugo L2.4a keep-visible approval; same owner re-hide gate as elevated '
  'unhide). No-op flags when none open; stamp still refreshed.';

COMMIT;

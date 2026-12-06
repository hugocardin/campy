-- #103 / #127 follow-up: one moderation-caps RPC + shared owner-hide-blocked
-- helper so can_hide pre-signal and set_campground_review_hidden cannot drift.
-- Additive after 20261206060555. Leave #103 open.
-- Live stamp: 20261206202628 (MCP apply_migration). Do not rename.

BEGIN;

-- Shared Hugo L2.4a gate: non-elevated callers blocked while elevated_unhide_at
-- is set. Used by can_hide / moderation_caps pre-signal and hide RPC.
CREATE OR REPLACE FUNCTION public._campy_owner_hide_blocked(
  p_elevated_unhide_at timestamptz,
  p_caller_elevated boolean
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT (NOT COALESCE(p_caller_elevated, false))
    AND p_elevated_unhide_at IS NOT NULL;
$$;

REVOKE ALL ON FUNCTION public._campy_owner_hide_blocked(timestamptz, boolean)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_owner_hide_blocked(timestamptz, boolean)
  FROM anon;
REVOKE ALL ON FUNCTION public._campy_owner_hide_blocked(timestamptz, boolean)
  FROM authenticated;

COMMENT ON FUNCTION public._campy_owner_hide_blocked(timestamptz, boolean) IS
  'Hugo L2.4a: true when a non-elevated caller must not hide because '
  'elevated_unhide_at is set. Shared by campground_reviews_can_hide, '
  'campground_reviews_moderation_caps, and set_campground_review_hidden '
  '(#103/#127). Does not check hide_rate_limited.';

-- Combined pre-signal: one 51-cap batch for can_hide + can_unhide.
CREATE OR REPLACE FUNCTION public.campground_reviews_moderation_caps(
  p_review_ids uuid[]
)
RETURNS TABLE (
  review_id uuid,
  can_hide boolean,
  can_unhide boolean
)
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

  -- Cap batch size — keep in sync with TS CAMPGROUND_REVIEWS_RPC_LIMIT_MAX
  -- (PAGE_LIMIT + 1 = 51). Single bound for both caps.
  IF cardinality(p_review_ids) > 51 THEN
    RAISE EXCEPTION 'campground_reviews_moderation_caps p_review_ids too long'
      USING ERRCODE = '22023';
  END IF;

  v_elevated := public.is_support_admin();

  RETURN QUERY
  SELECT
    r.id AS review_id,
    (
      r.hidden_at IS NULL
      AND NOT public._campy_owner_hide_blocked(r.elevated_unhide_at, v_elevated)
    ) AS can_hide,
    (
      r.hidden_at IS NOT NULL
      AND (
        v_elevated
        OR (
          r.hidden_by IS NOT DISTINCT FROM v_uid
          AND r.hidden_by_role IS NOT DISTINCT FROM 'owner'
        )
      )
    ) AS can_unhide
  FROM public.campground_reviews AS r
  WHERE r.id = ANY (p_review_ids)
    AND public.can_moderate_campground_reviews(r.campground_id);
END;
$$;

REVOKE ALL ON FUNCTION public.campground_reviews_moderation_caps(uuid[])
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.campground_reviews_moderation_caps(uuid[])
  FROM anon;
GRANT EXECUTE ON FUNCTION public.campground_reviews_moderation_caps(uuid[])
  TO authenticated;

COMMENT ON FUNCTION public.campground_reviews_moderation_caps(uuid[]) IS
  'Moderator pre-signal: can_hide + can_unhide in one pass (#103/#127). '
  'Only returns rows the caller may moderate (no existence leak). '
  'can_hide: elevated-approval / keep-visible stamp only (via '
  '_campy_owner_hide_blocked); does not check hide_rate_limited. '
  'can_unhide: elevated → any; owner → own hides stamped hidden_by_role=owner. '
  'Single CAMPGROUND_REVIEWS_RPC_LIMIT_MAX (=51) batch cap. Empty when '
  'unauthenticated. Does not expose hidden_by / elevated_unhide_at.';

-- Align can_hide with the shared blocked helper (probe / back-compat).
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

  -- Cap batch size — keep in sync with TS CAMPGROUND_REVIEWS_RPC_LIMIT_MAX
  -- (PAGE_LIMIT + 1 = 51). Same bound as campground_reviews_moderation_caps.
  IF cardinality(p_review_ids) > 51 THEN
    RAISE EXCEPTION 'campground_reviews_can_hide p_review_ids too long'
      USING ERRCODE = '22023';
  END IF;

  v_elevated := public.is_support_admin();

  RETURN QUERY
  SELECT
    r.id AS review_id,
    (
      NOT public._campy_owner_hide_blocked(r.elevated_unhide_at, v_elevated)
    ) AS can_hide
  FROM public.campground_reviews AS r
  WHERE r.id = ANY (p_review_ids)
    AND r.hidden_at IS NULL
    AND public.can_moderate_campground_reviews(r.campground_id);
END;
$$;

COMMENT ON FUNCTION public.campground_reviews_can_hide(uuid[]) IS
  'Moderator pre-signal: whether each visible review is not blocked by the '
  'elevated-approval / keep-visible stamp (#103/#126/#127). Uses shared '
  '_campy_owner_hide_blocked (same gate as set_campground_review_hidden). '
  'Only returns visible rows the caller may moderate (no existence leak). '
  'Does not check hide_rate_limited (submit RPC remains authoritative). '
  'Prefer campground_reviews_moderation_caps for new callers. Does not '
  'expose elevated_unhide_at. Empty when unauthenticated.';

-- Hide RPC: same elevated-approval gate via shared helper (body otherwise
-- matches tip 20261206054921).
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

    -- Hugo L2.4a: shared with can_hide / moderation_caps pre-signal.
    IF public._campy_owner_hide_blocked(v_elevated_unhide_at, v_caller_elevated) THEN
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
  'Hide/unhide for park owner / admin / platform_admin (#103/#115/L2.4/#117/#119/#103d/#124/L2.4a/#127). '
  'Hide requires a non-empty reason. Non-elevated unhide is uid-based (V1). '
  'Elevated stamp → cannot_unhide_elevated_hide; other hider → '
  'cannot_unhide_others_hide. Elevated unhide stamps elevated_unhide_at; '
  'elevated hide clears it (reverses keep-visible approval). Non-elevated '
  'hide blocked while stamp set via _campy_owner_hide_blocked (DETAIL '
  'cannot_hide_elevated_unhide) until guest edits. Preserve hide_rate_limited '
  '/ scoped reopen / elevated dismiss.';

COMMIT;

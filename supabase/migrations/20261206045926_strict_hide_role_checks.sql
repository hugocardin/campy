-- #103 leftovers from #123: strict role-on-hide CHECK + unhide auth via
-- hidden_by_role. Additive after live tip 20261206044307. Preserves
-- hide_rate_limited / scoped reopen / elevated dismiss. Leave #103 open.
-- Live stamp: 20261206045926 (MCP apply_migration). Do not rename.

BEGIN;

-- 0 hidden rows when #103d landed (and still 0 at this apply): require a role
-- whenever the review is hidden. Fail-closed for any future path that forgets
-- to stamp hidden_by_role.
ALTER TABLE public.campground_reviews
  DROP CONSTRAINT IF EXISTS campground_reviews_hidden_audit_chk;

ALTER TABLE public.campground_reviews
  ADD CONSTRAINT campground_reviews_hidden_audit_chk
  CHECK (
    (
      hidden_at IS NULL
      AND hidden_by IS NULL
      AND hidden_reason IS NULL
      AND hidden_by_role IS NULL
    )
    OR (
      hidden_at IS NOT NULL
      AND hidden_by_role IN ('owner', 'elevated')
    )
  );

COMMENT ON CONSTRAINT campground_reviews_hidden_audit_chk
  ON public.campground_reviews IS
  'Public when hidden_at/by/reason/by_role all NULL. When hidden, hidden_at '
  'and hidden_by_role (owner|elevated) are required; hidden_by may become '
  'NULL if moderator profile hard-deleted (#103/#103d).';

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

  SELECT r.campground_id, r.hidden_at, r.hidden_by, r.hidden_by_role, r.edited_at
    INTO v_campground_id, v_hidden_at, v_hidden_by, v_hidden_by_role, v_edited_at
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

    -- Non-elevated unhide: only the original owner-path hide (same uid +
    -- stamped owner). Refuse elevated stamps even when hidden_by matches
    -- (demoted-admin edge) — DETAIL cannot_unhide_others_hide.
    IF NOT v_caller_elevated
       AND (
         v_hidden_by IS DISTINCT FROM v_uid
         OR v_hidden_by_role IS DISTINCT FROM 'owner'
       ) THEN
      RAISE EXCEPTION 'set_campground_review_hidden cannot unhide another moderator hide'
        USING ERRCODE = '42501',
              DETAIL = 'cannot_unhide_others_hide';
    END IF;

    PERFORM set_config('campy.review_moderate', '1', true);

    UPDATE public.campground_reviews AS r
    SET
      hidden_at = NULL,
      hidden_by = NULL,
      hidden_reason = NULL,
      hidden_by_role = NULL,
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
  'Hide/unhide for park owner / admin / platform_admin (#103/#115/L2.4/#117/#119/#103d). '
  'Hide requires a non-empty reason. Non-elevated unhide only when hidden_by = '
  'caller AND hidden_by_role = owner (refuses elevated stamps / demoted-admin; '
  'DETAIL cannot_unhide_others_hide); support admin may unhide any. Hide marks '
  'open flags actioned (only this path sets actioned); non-elevated owner hide '
  'APPENDS owner_hide_audit (max 5 per review+owner per hour; DETAIL '
  'hide_rate_limited) and stamps hidden_by_role=owner; elevated hide stamps '
  'hidden_by_role=elevated (no audit row). Dual-role callers use elevated. '
  'Unhide dismisses open owner_hide_audit only and clears hidden_by_role. '
  'Owner unhide dismisses the callers own actioned source=report and reopens '
  'other actioned source=report filed after the last edit and at/before that '
  'hide. Support-admin unhide dismisses actioned source=report (prevents later '
  'owner reopen). Strict CHECK requires role on every hide. Canonical hide '
  'RPC — preserve hide_rate_limited / scoped reopen / elevated dismiss.';

-- Align UI can_unhide with the same owner-stamp rule (demoted-admin).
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

  v_elevated := public.is_support_admin();

  RETURN QUERY
  SELECT
    r.id AS review_id,
    (
      v_elevated
      OR (
        r.hidden_by IS NOT DISTINCT FROM v_uid
        AND r.hidden_by_role IS NOT DISTINCT FROM 'owner'
      )
    ) AS can_unhide
  FROM public.campground_reviews AS r
  WHERE r.id = ANY (p_review_ids)
    AND r.hidden_at IS NOT NULL
    AND public.can_moderate_campground_reviews(r.campground_id);
END;
$$;

COMMENT ON FUNCTION public.campground_reviews_can_unhide(uuid[]) IS
  'For moderators: whether the caller may unhide each review (#115/#103d). '
  'Only returns hidden rows the caller may moderate (no existence leak). '
  'Elevated (is_support_admin) → any; owner → only own hides stamped '
  'hidden_by_role=owner (not elevated / demoted-admin). Does not expose '
  'hidden_by. Empty when unauthenticated.';

COMMIT;

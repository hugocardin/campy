-- #119 review round-2 (do not edit 40854 / 41144).
-- 1) Document: live count of is_owner_flag AND source='report' AND status<>'open'
--    was 0 after 40854; open-only backfill remains intentional.
-- 2) Rate-cap owner_hide_audit appends: max 5 per (review, owner) per hour.
-- Preserves unhide reopen of actioned source=report flags (live sibling path).
-- Does NOT redefine list_open_flagged (source already in jsonb via #122 / 40945).

BEGIN;

COMMENT ON COLUMN public.campground_review_flags.source IS
  'report = guest/owner flag RPC (one per reporter per review). '
  'owner_hide_audit = append-only row from set_campground_review_hidden '
  '(park owner hide; not unique with reports) (#103/#117/#119). '
  'Backfill in 20261206040854 was intentionally open-only (hidden_by match); '
  'live count of is_owner_flag AND source=report AND status<>open was 0.';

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

  SELECT r.campground_id, r.hidden_at, r.hidden_by
    INTO v_campground_id, v_hidden_at, v_hidden_by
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
                DETAIL = 'flag_rate_limited';
      END IF;
    END IF;

    PERFORM set_config('campy.review_moderate', '1', true);

    UPDATE public.campground_reviews AS r
    SET
      hidden_at = now(),
      hidden_by = v_uid,
      hidden_reason = v_reason,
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

    IF NOT v_caller_elevated
       AND v_hidden_by IS DISTINCT FROM v_uid THEN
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
      updated_at = now()
    WHERE r.id = p_review_id
      AND r.hidden_at IS NOT NULL;

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated > 0 THEN
      -- Clear remaining open queue rows (incl. owner-hide audit).
      UPDATE public.campground_review_flags AS f
      SET status = 'dismissed'
      WHERE f.review_id = p_review_id
        AND f.status = 'open';

      -- Restore report flags actioned by this hide (#103).
      UPDATE public.campground_review_flags AS f
      SET status = 'open'
      WHERE f.review_id = p_review_id
        AND f.status = 'actioned'
        AND f.source = 'report';
    END IF;

    PERFORM set_config('campy.review_moderate', '', true);
  END IF;

  RETURN p_review_id;
END;
$$;

COMMENT ON FUNCTION public.set_campground_review_hidden(uuid, boolean, text) IS
  'Hide/unhide for park owner / admin / platform_admin (#103/#115/L2.4/#117/#119). '
  'Hide requires a non-empty reason. Owner may only unhide own hides; support '
  'admin may unhide any. Hide marks open flags actioned; non-elevated owner '
  'hide then APPENDS an owner_hide_audit flag (max 5 per review+owner per hour) '
  'without overwriting a prior source=report row. Unhide dismisses remaining '
  'open flags and reopens actioned source=report flags.';

COMMIT;

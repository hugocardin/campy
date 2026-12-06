-- #103 L2.4a: Hugo rule — after elevated unhide, park owners cannot hide
-- again until the guest edits rating/body. Persist elevated_unhide_at;
-- clear on successful guest content edit. Admins hide/unhide unchanged.
-- Additive after live tip 20261206050602. Preserves hide_rate_limited /
-- scoped reopen / elevated dismiss / cannot_unhide_* DETAILs.
-- Leave #103 open.
-- Live stamp: 20261206053851 (MCP apply_migration). Do not rename.

BEGIN;

ALTER TABLE public.campground_reviews
  ADD COLUMN IF NOT EXISTS elevated_unhide_at timestamptz;

COMMENT ON COLUMN public.campground_reviews.elevated_unhide_at IS
  'Set when a support admin unhides a review (approves the current content). '
  'While non-NULL, park owners cannot hide again. Cleared when the guest '
  'successfully edits rating/body. NULL = no elevated-unhide gate (#103 L2.4a).';

-- No client grants (DEFINER RPCs / trigger only). Review_fix strengthens to
-- REVOKE ALL (PUBLIC|anon|authenticated) like hidden_by_role 044307.
REVOKE SELECT (elevated_unhide_at)
  ON TABLE public.campground_reviews FROM authenticated;
REVOKE SELECT (elevated_unhide_at)
  ON TABLE public.campground_reviews FROM anon;
REVOKE UPDATE (elevated_unhide_at)
  ON TABLE public.campground_reviews FROM authenticated;
REVOKE UPDATE (elevated_unhide_at)
  ON TABLE public.campground_reviews FROM anon;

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

    -- Hugo L2.4a: elevated unhide approved this content version — owners
    -- may not hide again until the guest edits (clears elevated_unhide_at).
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
  'Hide requires a non-empty reason. Non-elevated unhide is uid-based (V1): '
  'hidden_by = caller AND hidden_by_role = owner — not any current park owner '
  'after transfer/delete. Elevated stamp (demoted-admin) → DETAIL '
  'cannot_unhide_elevated_hide; other hider → cannot_unhide_others_hide. '
  'Support admin may unhide any. After elevated unhide, elevated_unhide_at is '
  'stamped; non-elevated hide then raises DETAIL cannot_hide_elevated_unhide '
  'until the guest edits rating/body (clears the stamp). Support admin may '
  'still hide. Hide marks open flags actioned (only this path sets actioned); '
  'non-elevated owner hide APPENDS owner_hide_audit (max 5 per review+owner '
  'per hour; DETAIL hide_rate_limited) and stamps hidden_by_role=owner; '
  'elevated hide stamps hidden_by_role=elevated (no audit row). Dual-role '
  'callers use elevated. Unhide dismisses open owner_hide_audit only and '
  'clears hidden_by_role. Owner unhide dismisses the callers own actioned '
  'source=report and reopens other actioned source=report filed after the '
  'last edit and at/before that hide. Support-admin unhide dismisses '
  'actioned source=report (prevents later owner reopen). Strict CHECK '
  'requires role on every hide. Canonical hide RPC — preserve '
  'hide_rate_limited / scoped reopen / elevated dismiss / L2.4a gate.';

-- Freeze elevated_unhide_at with hide cols; clear on guest content edit.
CREATE OR REPLACE FUNCTION public.campground_reviews_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_confirmed_id integer;
  v_booking public.bookings%ROWTYPE;
  v_site_campground uuid;
  v_profile_name text;
  v_first text;
  v_today date := (timezone('utc', now()))::date;
  v_trusted boolean := public._campy_is_trusted_profile_writer();
  v_admin boolean := public.is_platform_admin();
  v_moderate boolean :=
    current_setting('campy.review_moderate', true) IS NOT DISTINCT FROM '1';
  v_owner_reply boolean :=
    current_setting('campy.review_owner_reply', true) IS NOT DISTINCT FROM '1';
BEGIN
  v_uid := (SELECT auth.uid());
  v_confirmed_id := public._campy_booking_status_id('confirmed');

  IF TG_OP = 'INSERT' THEN
    IF v_uid IS NULL THEN
      RAISE EXCEPTION 'campground_reviews require authenticated user'
        USING ERRCODE = '42501';
    END IF;

    NEW.user_id := v_uid;
    NEW.created_at := now();
    NEW.updated_at := now();
    NEW.edited_at := NULL;
    NEW.hidden_at := NULL;
    NEW.hidden_by := NULL;
    NEW.hidden_reason := NULL;
    NEW.hidden_by_role := NULL;
    NEW.elevated_unhide_at := NULL;
    NEW.owner_reply := NULL;
    NEW.owner_replied_at := NULL;
    NEW.owner_replied_by := NULL;
    NEW.booking_confirmed := true;

    SELECT *
      INTO v_booking
    FROM public.bookings AS b
    WHERE b.id = NEW.booking_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'campground_reviews booking not found'
        USING ERRCODE = 'U0005',
              DETAIL = 'booking_missing';
    END IF;

    IF v_booking.user_id IS DISTINCT FROM v_uid THEN
      RAISE EXCEPTION 'campground_reviews booking not owned'
        USING ERRCODE = 'U0005',
              DETAIL = 'not_owner';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.profiles AS p
      WHERE p.id = v_uid
        AND p.deleted_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'campground_reviews account deleted'
        USING ERRCODE = 'U0001';
    END IF;

    IF v_booking.status_id IS DISTINCT FROM v_confirmed_id THEN
      RAISE EXCEPTION 'campground_reviews booking not confirmed'
        USING ERRCODE = 'U0005',
              DETAIL = 'not_confirmed';
    END IF;

    IF v_booking.check_out >= v_today THEN
      RAISE EXCEPTION 'campground_reviews stay not ended'
        USING ERRCODE = 'U0005',
              DETAIL = 'stay_not_ended';
    END IF;

    SELECT s.campground_id
      INTO v_site_campground
    FROM public.sites AS s
    WHERE s.id = v_booking.site_id;

    IF v_site_campground IS NULL THEN
      RAISE EXCEPTION 'campground_reviews site missing'
        USING ERRCODE = 'U0005',
              DETAIL = 'site_missing';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.campgrounds AS c
      WHERE c.id = v_site_campground
        AND c.owner_id = v_uid
    ) THEN
      RAISE EXCEPTION 'campground_reviews owner cannot review own park'
        USING ERRCODE = 'U0005',
              DETAIL = 'owner_self_review';
    END IF;

    NEW.campground_id := v_site_campground;

    SELECT NULLIF(btrim(p.full_name), '')
      INTO v_profile_name
    FROM public.profiles AS p
    WHERE p.id = v_uid;

    IF v_profile_name IS NULL THEN
      NEW.author_display_name := NULL;
    ELSE
      v_first := split_part(v_profile_name, ' ', 1);
      IF char_length(v_first) > 120 THEN
        v_first := left(v_first, 120);
      END IF;
      NEW.author_display_name := NULLIF(btrim(v_first), '');
    END IF;

    IF NEW.body IS NOT NULL THEN
      NEW.body := replace(NEW.body, E'\r\n', E'\n');
      NEW.body := replace(NEW.body, E'\r', E'\n');
      NEW.body := NULLIF(btrim(NEW.body, E' \n\t'), '');
    END IF;

    RETURN NEW;
  END IF;

  -- UPDATE
  NEW.id := OLD.id;
  NEW.booking_id := OLD.booking_id;
  NEW.user_id := OLD.user_id;
  NEW.campground_id := OLD.campground_id;
  NEW.created_at := OLD.created_at;
  NEW.updated_at := now();
  NEW.edited_at := OLD.edited_at;

  IF NEW.rating IS DISTINCT FROM OLD.rating
     OR NEW.body IS DISTINCT FROM OLD.body
     OR NEW.hidden_at IS DISTINCT FROM OLD.hidden_at
     OR NEW.hidden_by IS DISTINCT FROM OLD.hidden_by
     OR NEW.hidden_reason IS DISTINCT FROM OLD.hidden_reason
     OR NEW.hidden_by_role IS DISTINCT FROM OLD.hidden_by_role
     OR NEW.elevated_unhide_at IS DISTINCT FROM OLD.elevated_unhide_at
     OR NEW.author_display_name IS DISTINCT FROM OLD.author_display_name
     OR NEW.owner_reply IS DISTINCT FROM OLD.owner_reply
     OR NEW.owner_replied_at IS DISTINCT FROM OLD.owner_replied_at
     OR NEW.owner_replied_by IS DISTINCT FROM OLD.owner_replied_by THEN
    NEW.booking_confirmed := OLD.booking_confirmed;
  END IF;

  IF NOT v_trusted AND NOT v_admin THEN
    NEW.author_display_name := OLD.author_display_name;
  END IF;

  -- Hide: park moderator. Reply: park owner only (admin reply-as-park deferred).
  IF v_moderate
     AND NOT v_trusted
     AND NOT public.can_moderate_campground_reviews(OLD.campground_id) THEN
    RAISE EXCEPTION 'campground_reviews moderate permission denied'
      USING ERRCODE = '42501';
  END IF;

  IF v_owner_reply
     AND NOT v_trusted
     AND NOT public.is_campground_park_owner(OLD.campground_id) THEN
    RAISE EXCEPTION 'campground_reviews owner_reply permission denied'
      USING ERRCODE = '42501';
  END IF;

  -- Freeze hide cols unless moderate GUC (also covers owner_reply path).
  IF NOT v_trusted AND NOT v_moderate THEN
    NEW.hidden_at := OLD.hidden_at;
    NEW.hidden_by := OLD.hidden_by;
    NEW.hidden_reason := OLD.hidden_reason;
    NEW.hidden_by_role := OLD.hidden_by_role;
    NEW.elevated_unhide_at := OLD.elevated_unhide_at;
  END IF;

  -- Freeze reply cols unless owner_reply GUC (also covers moderate path).
  IF NOT v_trusted AND NOT v_owner_reply THEN
    NEW.owner_reply := OLD.owner_reply;
    NEW.owner_replied_at := OLD.owner_replied_at;
    NEW.owner_replied_by := OLD.owner_replied_by;
  END IF;

  IF (v_moderate OR v_owner_reply) AND NOT v_trusted THEN
    NEW.rating := OLD.rating;
    NEW.body := OLD.body;
    NEW.author_display_name := OLD.author_display_name;
    NEW.edited_at := OLD.edited_at;
  END IF;

  IF v_admin
     AND NOT v_trusted
     AND NOT v_moderate
     AND NOT v_owner_reply
     AND (v_uid IS DISTINCT FROM OLD.user_id) THEN
    NEW.rating := OLD.rating;
    NEW.body := OLD.body;
  END IF;

  IF NOT v_trusted
     AND NOT (
       NEW.rating IS NOT DISTINCT FROM OLD.rating
       AND NEW.body IS NOT DISTINCT FROM OLD.body
       AND NEW.hidden_at IS NOT DISTINCT FROM OLD.hidden_at
       AND NEW.hidden_by IS NOT DISTINCT FROM OLD.hidden_by
       AND NEW.hidden_reason IS NOT DISTINCT FROM OLD.hidden_reason
       AND NEW.hidden_by_role IS NOT DISTINCT FROM OLD.hidden_by_role
       AND NEW.elevated_unhide_at IS NOT DISTINCT FROM OLD.elevated_unhide_at
       AND NEW.author_display_name IS NOT DISTINCT FROM OLD.author_display_name
       AND NEW.owner_reply IS NOT DISTINCT FROM OLD.owner_reply
       AND NEW.owner_replied_at IS NOT DISTINCT FROM OLD.owner_replied_at
       AND NEW.owner_replied_by IS NOT DISTINCT FROM OLD.owner_replied_by
     )
     AND EXISTS (
       SELECT 1
       FROM public.profiles AS p
       WHERE p.id = OLD.user_id
         AND p.deleted_at IS NOT NULL
     )
     AND NOT v_admin
     AND NOT v_moderate
     AND NOT v_owner_reply THEN
    RAISE EXCEPTION 'campground_reviews account deleted'
      USING ERRCODE = 'U0001';
  END IF;

  IF NOT v_trusted
     AND NOT v_admin
     AND NOT v_moderate
     AND NOT v_owner_reply
     AND (
       NEW.rating IS DISTINCT FROM OLD.rating
       OR NEW.body IS DISTINCT FROM OLD.body
       OR NEW.hidden_at IS DISTINCT FROM OLD.hidden_at
       OR NEW.author_display_name IS DISTINCT FROM OLD.author_display_name
     ) THEN
    SELECT *
      INTO v_booking
    FROM public.bookings AS b
    WHERE b.id = OLD.booking_id;

    IF NOT FOUND OR v_booking.status_id IS DISTINCT FROM v_confirmed_id THEN
      RAISE EXCEPTION 'campground_reviews booking not confirmed'
        USING ERRCODE = 'U0005',
              DETAIL = 'not_confirmed';
    END IF;
  END IF;

  IF NEW.body IS NOT NULL THEN
    NEW.body := replace(NEW.body, E'\r\n', E'\n');
    NEW.body := replace(NEW.body, E'\r', E'\n');
    NEW.body := NULLIF(btrim(NEW.body, E' \n\t'), '');
  END IF;

  IF NEW.hidden_reason IS NOT NULL THEN
    NEW.hidden_reason := replace(NEW.hidden_reason, E'\r\n', E'\n');
    NEW.hidden_reason := replace(NEW.hidden_reason, E'\r', E'\n');
    NEW.hidden_reason := NULLIF(btrim(NEW.hidden_reason, E' \n\t'), '');
  END IF;

  IF NEW.owner_reply IS NOT NULL THEN
    NEW.owner_reply := public._campy_normalize_owner_reply(NEW.owner_reply);
  END IF;

  -- Stamp / clear replied_at + replied_by with the reply text.
  IF v_owner_reply AND NOT v_trusted THEN
    IF NEW.owner_reply IS NULL THEN
      NEW.owner_replied_at := NULL;
      NEW.owner_replied_by := NULL;
    ELSIF NEW.owner_reply IS DISTINCT FROM OLD.owner_reply THEN
      NEW.owner_replied_at := now();
      NEW.owner_replied_by := v_uid;
    ELSE
      NEW.owner_replied_at := OLD.owner_replied_at;
      NEW.owner_replied_by := COALESCE(OLD.owner_replied_by, v_uid);
    END IF;
  END IF;

  IF NOT v_trusted
     AND NOT v_moderate
     AND NOT v_owner_reply
     AND v_uid IS NOT DISTINCT FROM OLD.user_id
     AND (
       NEW.rating IS DISTINCT FROM OLD.rating
       OR NEW.body IS DISTINCT FROM OLD.body
     ) THEN
    NEW.edited_at := now();
    -- Guest content edit supersedes elevated-unhide approval (Hugo L2.4a).
    NEW.elevated_unhide_at := NULL;
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.campground_reviews_before_write() IS
  'INSERT eligibility + UPDATE freeze. Hide cols (incl. hidden_by_role, '
  'elevated_unhide_at) via campy.review_moderate; owner_reply via '
  'campy.review_owner_reply. Guest rating/body edit clears elevated_unhide_at '
  '(Hugo L2.4a). Park-owner-only reply; freeze owner_replied_by '
  '(#103/#115/#118/#103d/L2.4a).';

COMMIT;

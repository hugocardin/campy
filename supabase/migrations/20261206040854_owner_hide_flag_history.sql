-- #103 leftover from #117: owner-hide audit must not overwrite guest-path
-- flags or prior hide-cycle rows under UNIQUE (review_id, reporter_id).
-- Add source + partial unique on reports; append owner_hide_audit rows.

BEGIN;

-- ---------------------------------------------------------------------------
-- source column + partial unique (one guest/owner report per reporter)
-- ---------------------------------------------------------------------------
ALTER TABLE public.campground_review_flags
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'report';

ALTER TABLE public.campground_review_flags
  DROP CONSTRAINT IF EXISTS campground_review_flags_source_chk;

ALTER TABLE public.campground_review_flags
  ADD CONSTRAINT campground_review_flags_source_chk
  CHECK (source IN ('report', 'owner_hide_audit'));

-- Best-effort: current open owner-hide queue rows → owner_hide_audit.
UPDATE public.campground_review_flags AS f
SET source = 'owner_hide_audit'
FROM public.campground_reviews AS r
WHERE f.review_id = r.id
  AND f.source = 'report'
  AND f.is_owner_flag = true
  AND f.status = 'open'
  AND r.hidden_at IS NOT NULL
  AND r.hidden_by = f.reporter_id;

ALTER TABLE public.campground_review_flags
  DROP CONSTRAINT IF EXISTS campground_review_flags_review_reporter_unique;

DROP INDEX IF EXISTS public.campground_review_flags_review_reporter_unique;

CREATE UNIQUE INDEX IF NOT EXISTS campground_review_flags_review_reporter_report_uidx
  ON public.campground_review_flags (review_id, reporter_id)
  WHERE source = 'report';

COMMENT ON COLUMN public.campground_review_flags.source IS
  'report = guest/owner flag RPC (one per reporter per review). '
  'owner_hide_audit = append-only row from set_campground_review_hidden '
  '(park owner hide; not unique with reports) (#103/#117).';

COMMENT ON TABLE public.campground_review_flags IS
  'Guest/owner reports + owner-hide audit rows on campground reviews (#103). '
  'One report per reporter per review (partial unique on source=report); '
  'owner_hide_audit rows append across hide cycles.';

-- ---------------------------------------------------------------------------
-- BEFORE INSERT: stamp source; rate-limit counts reports only
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.campground_review_flags_before_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_review public.campground_reviews%ROWTYPE;
  v_recent integer;
  v_trusted boolean := (
    nullif(current_setting('campy.review_moderate', true), '') = '1'
  );
BEGIN
  IF NOT public._campy_write_caller_allowed() THEN
    RAISE EXCEPTION 'campground_review_flags not allowed'
      USING ERRCODE = '42501';
  END IF;

  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'campground_review_flags require authenticated user'
      USING ERRCODE = '42501';
  END IF;

  IF NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'campground_review_flags account deleted'
      USING ERRCODE = 'U0001';
  END IF;

  NEW.reporter_id := v_uid;
  NEW.created_at := now();
  IF NEW.status IS NULL OR NOT v_trusted THEN
    NEW.status := 'open';
  END IF;

  IF NEW.reason IS NOT NULL THEN
    NEW.reason := replace(NEW.reason, E'\r\n', E'\n');
    NEW.reason := replace(NEW.reason, E'\r', E'\n');
    NEW.reason := NULLIF(btrim(NEW.reason, E' \n\t'), '');
  END IF;

  IF NEW.reason IS NULL THEN
    RAISE EXCEPTION 'campground_review_flags reason required'
      USING ERRCODE = '23502';
  END IF;

  -- Trusted path: set_campground_review_hidden owner-hide audit (review may
  -- already be hidden). Skip guest not_flaggable / rate limit, but still
  -- require can_moderate (same hardening as reviews before_write GUC path).
  IF v_trusted THEN
    SELECT *
      INTO v_review
    FROM public.campground_reviews AS r
    WHERE r.id = NEW.review_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'campground_review_flags review not flaggable'
        USING ERRCODE = 'U0005',
              DETAIL = 'not_flaggable';
    END IF;

    IF NOT public.can_moderate_campground_reviews(v_review.campground_id) THEN
      RAISE EXCEPTION 'campground_review_flags permission denied'
        USING ERRCODE = '42501';
    END IF;

    NEW.source := COALESCE(NEW.source, 'owner_hide_audit');
    IF NEW.source NOT IN ('report', 'owner_hide_audit') THEN
      RAISE EXCEPTION 'campground_review_flags invalid source'
        USING ERRCODE = '23514';
    END IF;

    NEW.is_owner_flag := COALESCE(
      NEW.is_owner_flag,
      public.is_campground_park_owner(v_review.campground_id)
    );
    RETURN NEW;
  END IF;

  -- Guest/owner report path: force source=report (ignore client).
  NEW.source := 'report';

  SELECT *
    INTO v_review
  FROM public.campground_reviews AS r
  WHERE r.id = NEW.review_id;

  -- Unified DETAIL so callers cannot distinguish missing vs hidden vs self.
  IF NOT FOUND
     OR v_review.user_id = v_uid
     OR v_review.hidden_at IS NOT NULL
     OR NOT v_review.booking_confirmed THEN
    RAISE EXCEPTION 'campground_review_flags review not flaggable'
      USING ERRCODE = 'U0005',
            DETAIL = 'not_flaggable';
  END IF;

  NEW.is_owner_flag := public.is_campground_park_owner(v_review.campground_id);

  PERFORM pg_advisory_xact_lock(
    hashtext('campy_review_flag:' || v_uid::text)
  );

  SELECT COUNT(*)::integer
    INTO v_recent
  FROM public.campground_review_flags AS f
  WHERE f.reporter_id = v_uid
    AND f.source = 'report'
    AND f.created_at > (now() - interval '1 hour');

  IF v_recent >= 10 THEN
    RAISE EXCEPTION 'campground_review_flags rate limited'
      USING ERRCODE = 'U0006',
            DETAIL = 'flag_rate_limited';
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.campground_review_flags_before_insert() IS
  'Stamp reporter/source/is_owner_flag/open; require _campy_write_caller_allowed; '
  'unified not_flaggable; advisory-locked 10/hour rate on source=report. When '
  'campy.review_moderate=1 (owner-hide audit), skip guest gates but require '
  'can_moderate; default source=owner_hide_audit (#103/#117).';

-- ---------------------------------------------------------------------------
-- Hide: append owner_hide_audit (no upsert on report unique)
-- ---------------------------------------------------------------------------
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
      UPDATE public.campground_review_flags AS f
      SET status = 'dismissed'
      WHERE f.review_id = p_review_id
        AND f.status = 'open';
    END IF;

    PERFORM set_config('campy.review_moderate', '', true);
  END IF;

  RETURN p_review_id;
END;
$$;

COMMENT ON FUNCTION public.set_campground_review_hidden(uuid, boolean, text) IS
  'Hide/unhide for park owner / admin / platform_admin (#103/#115/L2.4/#117). '
  'Hide requires a non-empty reason. Owner may only unhide own hides; support '
  'admin may unhide any. Hide marks open flags actioned; non-elevated owner '
  'hide then APPENDS an owner_hide_audit flag (reason = hide reason) without '
  'overwriting a prior source=report row. Unhide dismisses remaining open '
  'flags (does not reopen actioned guest flags).';

-- ---------------------------------------------------------------------------
-- Guest report: conflict only on source=report partial unique
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.flag_campground_review(
  p_review_id uuid,
  p_reason text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
  v_status text;
BEGIN
  IF NOT public._campy_write_caller_allowed() THEN
    RAISE EXCEPTION 'flag_campground_review not allowed'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.campground_review_flags (review_id, reason, source)
  VALUES (p_review_id, p_reason, 'report')
  ON CONFLICT (review_id, reporter_id) WHERE (source = 'report') DO UPDATE
  SET
    status = 'open',
    reason = EXCLUDED.reason,
    is_owner_flag = EXCLUDED.is_owner_flag,
    created_at = now()
  WHERE public.campground_review_flags.status = 'dismissed'
    AND EXISTS (
      SELECT 1
      FROM public.campground_reviews AS r
      WHERE r.id = EXCLUDED.review_id
        AND r.edited_at IS NOT NULL
        AND r.edited_at > public.campground_review_flags.created_at
    )
  RETURNING id INTO v_id;

  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;

  SELECT f.id, f.status
    INTO v_id, v_status
  FROM public.campground_review_flags AS f
  WHERE f.review_id = p_review_id
    AND f.reporter_id = (SELECT auth.uid())
    AND f.source = 'report';

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'flag_campground_review failed'
      USING ERRCODE = 'P0001';
  END IF;

  -- Dismissed but review not edited since the flag → refuse (unified DETAIL).
  IF v_status = 'dismissed' THEN
    RAISE EXCEPTION 'flag_campground_review review not flaggable'
      USING ERRCODE = 'U0005',
            DETAIL = 'not_flaggable';
  END IF;

  -- open / actioned: treat as success (idempotent).
  RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.flag_campground_review(uuid, text) IS
  'Insert a review flag for the caller (#103/#115/#117). SECURITY DEFINER. '
  'ON CONFLICT (source=report) reopens dismissed only when '
  'campground_reviews.edited_at > flag.created_at (post-edit re-report), '
  'copying reason + is_owner_flag from EXCLUDED. Open/actioned return '
  'existing id; dismissed without a later edit raises not_flaggable. '
  'Does not touch owner_hide_audit rows.';

-- ---------------------------------------------------------------------------
-- my_flagged: reports only (owner-hide audits are not guest "already flagged")
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.my_flagged_review_ids(p_campground_id uuid)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT f.review_id
  FROM public.campground_review_flags AS f
  INNER JOIN public.campground_reviews AS r ON r.id = f.review_id
  WHERE f.reporter_id = (SELECT auth.uid())
    AND f.source = 'report'
    AND p_campground_id IS NOT NULL
    AND r.campground_id = p_campground_id
    AND NOT (
      f.status = 'dismissed'
      AND r.edited_at IS NOT NULL
      AND r.edited_at > f.created_at
    );
$$;

COMMENT ON FUNCTION public.my_flagged_review_ids(uuid) IS
  'Review ids the caller has flagged at a park (source=report only). Omits '
  'dismissed only when campground_reviews.edited_at > flag.created_at so the '
  'guest UI can re-flag after an edit; otherwise keeps dismissed so the '
  'button stays off. Owner-hide audits are excluded (#103/#117).';

COMMIT;

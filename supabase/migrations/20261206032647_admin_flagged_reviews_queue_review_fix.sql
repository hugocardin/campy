-- L2.4 review-fix for #117 (do not edit 20261206031723).
-- 1) Trusted flag-insert path also requires can_moderate_campground_reviews
-- 2) Hide requires non-null reason (no English 'Owner hide' fallback)
-- 3) list_open_flagged_campground_reviews hard-capped (+ has_more)
-- 4) flag_campground_review: reopen dismissed row on conflict (edit re-report)

BEGIN;

-- ---------------------------------------------------------------------------
-- Flags BEFORE INSERT: trusted path must still be a moderator for that park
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

    NEW.is_owner_flag := COALESCE(
      NEW.is_owner_flag,
      public.is_campground_park_owner(v_review.campground_id)
    );
    RETURN NEW;
  END IF;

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
  'Stamp reporter/is_owner_flag/open; require _campy_write_caller_allowed; '
  'unified not_flaggable; advisory-locked 10/hour rate. When '
  'campy.review_moderate=1 (owner-hide audit), skip guest gates but require '
  'can_moderate_campground_reviews (#103/L2.4/#117).';

-- ---------------------------------------------------------------------------
-- Hide requires reason; owner audit uses that reason (no English fallback)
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

      -- Park owner hide: surface on support queue using the required hide reason.
      IF NOT v_caller_elevated THEN
        INSERT INTO public.campground_review_flags (
          review_id,
          reporter_id,
          reason,
          status,
          is_owner_flag
        )
        VALUES (
          p_review_id,
          v_uid,
          v_reason,
          'open',
          true
        )
        ON CONFLICT (review_id, reporter_id) DO UPDATE
        SET
          status = 'open',
          reason = EXCLUDED.reason,
          is_owner_flag = true,
          created_at = now();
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
  'hide then opens an owner audit flag (reason = hide reason). Unhide '
  'dismisses remaining open flags (does not reopen actioned guest flags).';

-- ---------------------------------------------------------------------------
-- Reopen dismissed flag on re-report (cheap path after guest edit / dismiss)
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
BEGIN
  IF NOT public._campy_write_caller_allowed() THEN
    RAISE EXCEPTION 'flag_campground_review not allowed'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.campground_review_flags (review_id, reason)
  VALUES (p_review_id, p_reason)
  ON CONFLICT (review_id, reporter_id) DO UPDATE
  SET
    status = 'open',
    reason = EXCLUDED.reason,
    created_at = now()
  WHERE public.campground_review_flags.status = 'dismissed'
  RETURNING id INTO v_id;

  -- Unique conflict on open/actioned → no UPDATE (WHERE false) → v_id NULL.
  -- Treat as success for open (already flagged); actioned stays closed to
  -- re-report until a future #103 policy.
  IF v_id IS NULL THEN
    SELECT f.id
      INTO v_id
    FROM public.campground_review_flags AS f
    WHERE f.review_id = p_review_id
      AND f.reporter_id = (SELECT auth.uid());

    IF v_id IS NULL THEN
      RAISE EXCEPTION 'flag_campground_review failed'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.flag_campground_review(uuid, text) IS
  'Insert a review flag for the caller (#103/#115/#117). SECURITY DEFINER. '
  'ON CONFLICT reopens a dismissed row so reporters can re-flag after dismiss '
  '(e.g. post-edit abuse). Open/actioned conflicts return existing id.';

-- ---------------------------------------------------------------------------
-- Cap open-flag groups (spam-wave guard) + has_more
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.list_open_flagged_campground_reviews();

CREATE OR REPLACE FUNCTION public.list_open_flagged_campground_reviews(
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  review_id uuid,
  campground_id uuid,
  campground_name text,
  rating smallint,
  body text,
  author_display_name text,
  review_created_at timestamptz,
  hidden_at timestamptz,
  flag_count integer,
  has_owner_flag boolean,
  latest_flag_at timestamptz,
  flags jsonb,
  has_more boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := 50;
BEGIN
  IF NOT public.is_support_admin() THEN
    RAISE EXCEPTION 'list_open_flagged_campground_reviews permission denied'
      USING ERRCODE = '42501';
  END IF;

  IF p_limit IS NOT NULL THEN
    IF p_limit < 1 OR p_limit > 100 THEN
      RAISE EXCEPTION 'list_open_flagged_campground_reviews p_limit out of range'
        USING ERRCODE = '22023';
    END IF;
    v_limit := p_limit;
  END IF;

  RETURN QUERY
  WITH grouped AS (
    SELECT
      r.id AS review_id,
      r.campground_id,
      c.name AS campground_name,
      r.rating,
      r.body,
      r.author_display_name,
      r.created_at AS review_created_at,
      r.hidden_at,
      COUNT(f.id)::integer AS flag_count,
      BOOL_OR(f.is_owner_flag) AS has_owner_flag,
      MAX(f.created_at) AS latest_flag_at,
      COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'id', f.id,
            'reason', f.reason,
            'isOwnerFlag', f.is_owner_flag,
            'createdAt', f.created_at
          )
          ORDER BY f.is_owner_flag DESC, f.created_at DESC
        ),
        '[]'::jsonb
      ) AS flags
    FROM public.campground_review_flags AS f
    INNER JOIN public.campground_reviews AS r ON r.id = f.review_id
    INNER JOIN public.campgrounds AS c ON c.id = r.campground_id
    WHERE f.status = 'open'
    GROUP BY
      r.id,
      r.campground_id,
      c.name,
      r.rating,
      r.body,
      r.author_display_name,
      r.created_at,
      r.hidden_at
  ),
  ordered AS (
    SELECT *
    FROM grouped AS g
    ORDER BY g.has_owner_flag DESC, g.latest_flag_at DESC
  ),
  counted AS (
    SELECT COUNT(*)::integer AS total FROM ordered
  )
  SELECT
    o.review_id,
    o.campground_id,
    o.campground_name,
    o.rating,
    o.body,
    o.author_display_name,
    o.review_created_at,
    o.hidden_at,
    o.flag_count,
    o.has_owner_flag,
    o.latest_flag_at,
    o.flags,
    (c.total > v_limit) AS has_more
  FROM ordered AS o
  CROSS JOIN counted AS c
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.list_open_flagged_campground_reviews(integer)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_open_flagged_campground_reviews(integer)
  FROM anon;
GRANT EXECUTE ON FUNCTION public.list_open_flagged_campground_reviews(integer)
  TO authenticated;

COMMENT ON FUNCTION public.list_open_flagged_campground_reviews(integer) IS
  'Support admin queue: open flags grouped by review, owner flags first; '
  'hard-capped (default 50, max 100) with has_more (#103/L2.4/#117).';

COMMIT;

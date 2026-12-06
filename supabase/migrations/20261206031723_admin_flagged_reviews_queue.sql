-- L2.4: admin flagged-reviews queue (#103 leftover after #115).
-- Idempotent follow-up — do not edit earlier flag/hide migrations.
--
-- 1) is_support_admin() — role admin | platform_admin (live profile)
-- 2) Flags SELECT for support admins (queue), not park owners
-- 3) dismiss_campground_review_flags — open → dismissed (support only)
-- 4) list_open_flagged_campground_reviews — grouped open-flag payload
-- 5) Owner hide: auto-open an owner audit flag for the queue; unhide
--    dismisses remaining open flags (keeps queue honest). Owner hide kept.

BEGIN;

-- ---------------------------------------------------------------------------
-- Support-admin helper (admin = global support; platform_admin = full control)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_support_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles AS p
    INNER JOIN public.user_roles AS r ON r.id = p.role_id
    WHERE p.id = (SELECT auth.uid())
      AND p.deleted_at IS NULL
      AND r.code IN ('admin', 'platform_admin')
  );
$$;

REVOKE ALL ON FUNCTION public.is_support_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_support_admin() FROM anon;
GRANT EXECUTE ON FUNCTION public.is_support_admin() TO authenticated;

COMMENT ON FUNCTION public.is_support_admin() IS
  'True when auth.uid() has role admin or platform_admin and live profile '
  '(L2.4 flagged-reviews queue). Admin = global support; not park-scoped.';

-- ---------------------------------------------------------------------------
-- Flags SELECT: support admins (queue) — owners still only see own flags
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS campground_review_flags_select_platform_admin
  ON public.campground_review_flags;

DROP POLICY IF EXISTS campground_review_flags_select_support_admin
  ON public.campground_review_flags;

CREATE POLICY campground_review_flags_select_support_admin
  ON public.campground_review_flags
  FOR SELECT TO authenticated
  USING ((SELECT public.is_support_admin()));

COMMENT ON TABLE public.campground_review_flags IS
  'Guest/owner flags on campground reviews (#103/#115/L2.4). One flag per '
  'reporter per review. Client INSERT revoked — use flag_campground_review. '
  'SELECT: own rows + support admin (admin|platform_admin). Owners do not see '
  'other reporters.';

-- ---------------------------------------------------------------------------
-- Trusted moderation insert path (owner-hide audit flag after review hidden)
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
  -- already be hidden). Skip guest not_flaggable / rate limit.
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
  'campy.review_moderate=1 (owner-hide audit), skip guest gates (#103/L2.4).';

-- ---------------------------------------------------------------------------
-- set_campground_review_hidden: owner-hide → open audit flag; unhide dismisses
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
  v_audit_reason text;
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
    -- Already hidden: no-op (preserve original audit trail).
    IF v_hidden_at IS NOT NULL THEN
      RETURN p_review_id;
    END IF;

    v_reason := p_reason;
    IF v_reason IS NOT NULL THEN
      v_reason := replace(v_reason, E'\r\n', E'\n');
      v_reason := replace(v_reason, E'\r', E'\n');
      v_reason := NULLIF(btrim(v_reason, E' \n\t'), '');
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

      -- Park owner hide: surface on support queue (keep owner hide; audit via flag).
      IF NOT v_caller_elevated THEN
        v_audit_reason := COALESCE(v_reason, 'Owner hide');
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
          v_audit_reason,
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
    -- Already visible: no-op.
    IF v_hidden_at IS NULL THEN
      RETURN p_review_id;
    END IF;

    -- Non-elevated (park owner): may only unhide hides they made themselves.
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

    -- Clear remaining open queue rows (incl. owner-hide audit). Guest flags
    -- previously actioned stay actioned — reopen deferred (#103).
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
  'Hide/unhide for park owner / admin / platform_admin (#103/#115/L2.4). '
  'Owner may only unhide own hides; support admin may unhide any. Hide marks '
  'open flags actioned; non-elevated owner hide then opens an owner audit flag '
  'for the support queue. Unhide dismisses remaining open flags (does not '
  'reopen actioned guest flags).';

-- ---------------------------------------------------------------------------
-- Dismiss open flags for a review (support admin only)
-- ---------------------------------------------------------------------------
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

  RETURN p_review_id;
END;
$$;

REVOKE ALL ON FUNCTION public.dismiss_campground_review_flags(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dismiss_campground_review_flags(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.dismiss_campground_review_flags(uuid)
  TO authenticated;

COMMENT ON FUNCTION public.dismiss_campground_review_flags(uuid) IS
  'Support admin (admin|platform_admin): open → dismissed for one review '
  '(L2.4 queue). Does not change hidden_at. No-op when no open flags.';

-- ---------------------------------------------------------------------------
-- List open flags grouped by review (support admin)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_open_flagged_campground_reviews()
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
  flags jsonb
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT public.is_support_admin() THEN
    RAISE EXCEPTION 'list_open_flagged_campground_reviews permission denied'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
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
  ORDER BY
    BOOL_OR(f.is_owner_flag) DESC,
    MAX(f.created_at) DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_open_flagged_campground_reviews() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_open_flagged_campground_reviews() FROM anon;
GRANT EXECUTE ON FUNCTION public.list_open_flagged_campground_reviews()
  TO authenticated;

COMMENT ON FUNCTION public.list_open_flagged_campground_reviews() IS
  'Support admin queue: open flags grouped by review, owner flags first (L2.4).';

COMMIT;

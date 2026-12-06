-- #115 review fix: flags/moderation follow-up (do not edit 24118).
-- Idempotent.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Relax hidden audit CHECK vs hidden_by ON DELETE SET NULL
-- ---------------------------------------------------------------------------
ALTER TABLE public.campground_reviews
  DROP CONSTRAINT IF EXISTS campground_reviews_hidden_audit_chk;

ALTER TABLE public.campground_reviews
  ADD CONSTRAINT campground_reviews_hidden_audit_chk
  CHECK (
    (hidden_at IS NULL AND hidden_by IS NULL AND hidden_reason IS NULL)
    OR (hidden_at IS NOT NULL)
  );

COMMENT ON CONSTRAINT campground_reviews_hidden_audit_chk
  ON public.campground_reviews IS
  'Public when all three NULL. When hidden, hidden_at required; hidden_by may '
  'become NULL if the moderator profile is hard-deleted (ON DELETE SET NULL).';

-- ---------------------------------------------------------------------------
-- Document: admin is global (any park); owner scoped to owner_id
-- ---------------------------------------------------------------------------
COMMENT ON FUNCTION public.can_moderate_campground_reviews(uuid) IS
  'Park owner (campgrounds.owner_id) OR role admin/platform_admin with live '
  'profile (#103/#115). Role admin is global (any park) — intentional Phase E '
  'parity with platform park-ops support; not per-park staff.';

-- ---------------------------------------------------------------------------
-- 5. Revoke hidden_by / hidden_reason from authenticated (DEFINER path only)
-- ---------------------------------------------------------------------------
REVOKE SELECT (hidden_by, hidden_reason)
  ON TABLE public.campground_reviews FROM authenticated;

-- ---------------------------------------------------------------------------
-- 6. Flags: revoke table INSERT; platform_admin-only SELECT (not owners)
-- ---------------------------------------------------------------------------
REVOKE INSERT ON TABLE public.campground_review_flags FROM authenticated;
-- Keep SELECT for select_own + platform_admin policy below.

DROP POLICY IF EXISTS campground_review_flags_insert_own
  ON public.campground_review_flags;

DROP POLICY IF EXISTS campground_review_flags_select_moderator
  ON public.campground_review_flags;

DROP POLICY IF EXISTS campground_review_flags_select_platform_admin
  ON public.campground_review_flags;

CREATE POLICY campground_review_flags_select_platform_admin
  ON public.campground_review_flags
  FOR SELECT TO authenticated
  USING ((SELECT public.is_platform_admin()));

COMMENT ON TABLE public.campground_review_flags IS
  'Guest/owner flags on campground reviews (#103/#115). One flag per reporter '
  'per review. Client INSERT revoked — use flag_campground_review RPC. '
  'SELECT: own rows + platform_admin (owners do not see reporter_id).';

-- ---------------------------------------------------------------------------
-- Moderator SELECT: confirmed only (still includes hidden)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS campground_reviews_select_moderator ON public.campground_reviews;
CREATE POLICY campground_reviews_select_moderator
  ON public.campground_reviews
  FOR SELECT TO authenticated
  USING (
    booking_confirmed
    AND public.can_moderate_campground_reviews(campground_id)
  );

-- ---------------------------------------------------------------------------
-- Flag BEFORE INSERT: write_caller_allowed + unified not_flaggable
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
  NEW.status := 'open';

  IF NEW.reason IS NOT NULL THEN
    NEW.reason := replace(NEW.reason, E'\r\n', E'\n');
    NEW.reason := replace(NEW.reason, E'\r', E'\n');
    NEW.reason := NULLIF(btrim(NEW.reason, E' \n\t'), '');
  END IF;

  IF NEW.reason IS NULL THEN
    RAISE EXCEPTION 'campground_review_flags reason required'
      USING ERRCODE = '23502';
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
  'unified not_flaggable; advisory-locked 10/hour rate (#103/#115 review).';

-- Flag RPC: SECURITY DEFINER (table INSERT revoked from authenticated)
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
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.flag_campground_review(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.flag_campground_review(uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.flag_campground_review(uuid, text) TO authenticated;

COMMENT ON FUNCTION public.flag_campground_review(uuid, text) IS
  'Insert a review flag for the caller (#103/#115). SECURITY DEFINER — table '
  'INSERT revoked from authenticated; trigger enforces rules.';

-- ---------------------------------------------------------------------------
-- 3. before_write: GUC moderate path also requires can_moderate
-- ---------------------------------------------------------------------------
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
     OR NEW.author_display_name IS DISTINCT FROM OLD.author_display_name THEN
    NEW.booking_confirmed := OLD.booking_confirmed;
  END IF;

  IF NOT v_trusted AND NOT v_admin THEN
    NEW.author_display_name := OLD.author_display_name;
  END IF;

  -- GUC alone is not enough — must also be a park moderator (#115 review).
  IF v_moderate
     AND NOT v_trusted
     AND NOT public.can_moderate_campground_reviews(OLD.campground_id) THEN
    RAISE EXCEPTION 'campground_reviews moderate permission denied'
      USING ERRCODE = '42501';
  END IF;

  IF NOT v_trusted AND NOT v_moderate THEN
    NEW.hidden_at := OLD.hidden_at;
    NEW.hidden_by := OLD.hidden_by;
    NEW.hidden_reason := OLD.hidden_reason;
  END IF;

  IF v_moderate AND NOT v_trusted THEN
    NEW.rating := OLD.rating;
    NEW.body := OLD.body;
    NEW.author_display_name := OLD.author_display_name;
    NEW.edited_at := OLD.edited_at;
  END IF;

  IF v_admin
     AND NOT v_trusted
     AND NOT v_moderate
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
       AND NEW.author_display_name IS NOT DISTINCT FROM OLD.author_display_name
     )
     AND EXISTS (
       SELECT 1
       FROM public.profiles AS p
       WHERE p.id = OLD.user_id
         AND p.deleted_at IS NOT NULL
     )
     AND NOT v_admin
     AND NOT v_moderate THEN
    RAISE EXCEPTION 'campground_reviews account deleted'
      USING ERRCODE = 'U0001';
  END IF;

  IF NOT v_trusted
     AND NOT v_admin
     AND NOT v_moderate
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

  IF NOT v_trusted
     AND NOT v_moderate
     AND v_uid IS NOT DISTINCT FROM OLD.user_id
     AND (
       NEW.rating IS DISTINCT FROM OLD.rating
       OR NEW.body IS DISTINCT FROM OLD.body
     ) THEN
    NEW.edited_at := now();
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.campground_reviews_before_write() IS
  'BEFORE INSERT/UPDATE campground_reviews (L2/#102/#103/#109/#115): force user_id, '
  'derive campground_id, first-name or NULL, check_out < UTC today, set '
  'booking_confirmed, block park owners via campgrounds.owner_id, freeze admin '
  'non-owner rating/body, trusted-writer anonymize bypass, edited_at on owner '
  'rating/body change, freeze hidden_* unless campy.review_moderate GUC AND '
  'can_moderate_campground_reviews. U0005 = not eligible; U0001 = soft-deleted.';

-- ---------------------------------------------------------------------------
-- 4. Hide/unhide: explicit transitions; no audit overwrite; owner ≠
--    cannot undo platform_admin hide; reject NULL p_hide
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

  v_caller_elevated := public.is_platform_admin()
    OR EXISTS (
      SELECT 1
      FROM public.profiles AS p
      INNER JOIN public.user_roles AS r ON r.id = p.role_id
      WHERE p.id = v_uid
        AND p.deleted_at IS NULL
        AND r.code = 'admin'
    );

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
    END IF;

    PERFORM set_config('campy.review_moderate', '', true);
  ELSE
    -- Already visible: no-op.
    IF v_hidden_at IS NULL THEN
      RETURN p_review_id;
    END IF;

    -- Owner cannot undo a platform_admin hide (admin/platform_admin may).
    IF NOT v_caller_elevated
       AND EXISTS (
         SELECT 1
         FROM public.profiles AS p
         INNER JOIN public.user_roles AS r ON r.id = p.role_id
         WHERE p.id = v_hidden_by
           AND r.code = 'platform_admin'
       ) THEN
      RAISE EXCEPTION 'set_campground_review_hidden cannot unhide platform_admin hide'
        USING ERRCODE = '42501',
              DETAIL = 'cannot_unhide_platform_admin';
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

    -- Flags stay actioned after unhide (queue reopen deferred with admin UI).
    PERFORM set_config('campy.review_moderate', '', true);
  END IF;

  RETURN p_review_id;
END;
$$;

REVOKE ALL ON FUNCTION public.set_campground_review_hidden(uuid, boolean, text)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_campground_review_hidden(uuid, boolean, text)
  FROM anon;
GRANT EXECUTE ON FUNCTION public.set_campground_review_hidden(uuid, boolean, text)
  TO authenticated;

COMMENT ON FUNCTION public.set_campground_review_hidden(uuid, boolean, text) IS
  'Hide/unhide for park owner / admin / platform_admin (#103/#115). Rejects '
  'NULL p_hide; no-op when already in target state (preserves audit on re-hide); '
  'owner cannot unhide a platform_admin hide; hide marks open flags actioned. '
  'Unhide does not reopen flags (deferred with admin queue).';

COMMIT;

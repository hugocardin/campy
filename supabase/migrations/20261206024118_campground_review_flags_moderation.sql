-- #103: campground review flags + hide/unhide moderation (L2 leftovers).
-- Guests flag; park owner / admin / platform_admin hide with audit.
-- Idempotent. Does not finish #103 (no flagged-reviews admin screen, owner reply, pagination).

BEGIN;

-- ---------------------------------------------------------------------------
-- Audit columns on reviews
-- ---------------------------------------------------------------------------
ALTER TABLE public.campground_reviews
  ADD COLUMN IF NOT EXISTS hidden_by uuid REFERENCES public.profiles (id) ON DELETE SET NULL;

ALTER TABLE public.campground_reviews
  ADD COLUMN IF NOT EXISTS hidden_reason text;

ALTER TABLE public.campground_reviews
  DROP CONSTRAINT IF EXISTS campground_reviews_hidden_reason_chk;

ALTER TABLE public.campground_reviews
  ADD CONSTRAINT campground_reviews_hidden_reason_chk
  CHECK (
    hidden_reason IS NULL
    OR (
      hidden_reason = btrim(hidden_reason)
      AND char_length(hidden_reason) >= 1
      AND char_length(hidden_reason) <= 500
      AND hidden_reason !~ E'[\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    )
  );

ALTER TABLE public.campground_reviews
  DROP CONSTRAINT IF EXISTS campground_reviews_hidden_audit_chk;

ALTER TABLE public.campground_reviews
  ADD CONSTRAINT campground_reviews_hidden_audit_chk
  CHECK (
    (hidden_at IS NULL AND hidden_by IS NULL AND hidden_reason IS NULL)
    OR (hidden_at IS NOT NULL AND hidden_by IS NOT NULL)
  );

COMMENT ON COLUMN public.campground_reviews.hidden_by IS
  'Moderator who hid the review (profiles.id). Cleared on unhide (#103).';

COMMENT ON COLUMN public.campground_reviews.hidden_reason IS
  'Optional moderator reason (1–500). Cleared on unhide (#103).';

-- ---------------------------------------------------------------------------
-- Role helpers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_campground_park_owner(p_campground_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.campgrounds AS c
    WHERE c.id = p_campground_id
      AND c.owner_id = (SELECT auth.uid())
  );
$$;

REVOKE ALL ON FUNCTION public.is_campground_park_owner(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_campground_park_owner(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.is_campground_park_owner(uuid) TO authenticated;

COMMENT ON FUNCTION public.is_campground_park_owner(uuid) IS
  'True when auth.uid() is campgrounds.owner_id. SECURITY DEFINER (#103 flags / moderate).';

CREATE OR REPLACE FUNCTION public.can_moderate_campground_reviews(p_campground_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    p_campground_id IS NOT NULL
    AND (SELECT auth.uid()) IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.profiles AS p
      INNER JOIN public.user_roles AS r ON r.id = p.role_id
      WHERE p.id = (SELECT auth.uid())
        AND p.deleted_at IS NULL
        AND (
          r.code IN ('admin', 'platform_admin')
          OR EXISTS (
            SELECT 1
            FROM public.campgrounds AS c
            WHERE c.id = p_campground_id
              AND c.owner_id = p.id
          )
        )
    );
$$;

REVOKE ALL ON FUNCTION public.can_moderate_campground_reviews(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.can_moderate_campground_reviews(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.can_moderate_campground_reviews(uuid) TO authenticated;

COMMENT ON FUNCTION public.can_moderate_campground_reviews(uuid) IS
  'Park owner (owner_id) or role admin/platform_admin with live profile (#103).';

-- ---------------------------------------------------------------------------
-- Flags table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.campground_review_flags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL REFERENCES public.campground_reviews (id) ON DELETE CASCADE,
  reporter_id uuid NOT NULL REFERENCES public.profiles (id) ON DELETE CASCADE,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  is_owner_flag boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT campground_review_flags_review_reporter_unique UNIQUE (review_id, reporter_id),
  CONSTRAINT campground_review_flags_status_chk
    CHECK (status IN ('open', 'dismissed', 'actioned')),
  CONSTRAINT campground_review_flags_reason_chk
    CHECK (
      reason = btrim(reason)
      AND char_length(reason) >= 1
      AND char_length(reason) <= 500
      AND reason !~ E'[\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    )
);

CREATE INDEX IF NOT EXISTS campground_review_flags_review_status_idx
  ON public.campground_review_flags (review_id, status);

CREATE INDEX IF NOT EXISTS campground_review_flags_reporter_created_idx
  ON public.campground_review_flags (reporter_id, created_at DESC);

CREATE INDEX IF NOT EXISTS campground_review_flags_open_owner_idx
  ON public.campground_review_flags (status, is_owner_flag DESC, created_at DESC)
  WHERE status = 'open';

COMMENT ON TABLE public.campground_review_flags IS
  'Guest/owner flags on campground reviews (#103). One flag per reporter per review.';

COMMENT ON COLUMN public.campground_review_flags.is_owner_flag IS
  'True when reporter was campgrounds.owner_id at insert time (priority for admins).';

COMMENT ON COLUMN public.campground_review_flags.status IS
  'open | dismissed | actioned. Hide marks open → actioned.';

ALTER TABLE public.campground_review_flags ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'campground_review_flags'
  LOOP
    EXECUTE format(
      'DROP POLICY IF EXISTS %I ON public.campground_review_flags',
      pol.policyname
    );
  END LOOP;
END $$;

CREATE POLICY campground_review_flags_select_own
  ON public.campground_review_flags
  FOR SELECT TO authenticated
  USING (reporter_id = (SELECT auth.uid()));

CREATE POLICY campground_review_flags_select_moderator
  ON public.campground_review_flags
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.campground_reviews AS r
      WHERE r.id = campground_review_flags.review_id
        AND public.can_moderate_campground_reviews(r.campground_id)
    )
  );

CREATE POLICY campground_review_flags_insert_own
  ON public.campground_review_flags
  FOR INSERT TO authenticated
  WITH CHECK (reporter_id = (SELECT auth.uid()));

-- No client UPDATE/DELETE — status changes via SECURITY DEFINER hide RPC.

REVOKE ALL ON TABLE public.campground_review_flags FROM PUBLIC;
REVOKE ALL ON TABLE public.campground_review_flags FROM anon;
REVOKE ALL ON TABLE public.campground_review_flags FROM authenticated;

GRANT SELECT, INSERT ON TABLE public.campground_review_flags TO authenticated;
GRANT ALL ON TABLE public.campground_review_flags TO service_role;

-- ---------------------------------------------------------------------------
-- BEFORE INSERT flag: stamp identity, owner bit, rate limit, no self-flag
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

  IF NOT FOUND THEN
    RAISE EXCEPTION 'campground_review_flags review not found'
      USING ERRCODE = 'U0005',
            DETAIL = 'review_missing';
  END IF;

  IF v_review.user_id = v_uid THEN
    RAISE EXCEPTION 'campground_review_flags cannot flag own review'
      USING ERRCODE = 'U0005',
            DETAIL = 'self_flag';
  END IF;

  IF v_review.hidden_at IS NOT NULL OR NOT v_review.booking_confirmed THEN
    RAISE EXCEPTION 'campground_review_flags review not flaggable'
      USING ERRCODE = 'U0005',
            DETAIL = 'not_flaggable';
  END IF;

  NEW.is_owner_flag := public.is_campground_park_owner(v_review.campground_id);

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

DROP TRIGGER IF EXISTS trg_campground_review_flags_before_insert
  ON public.campground_review_flags;
CREATE TRIGGER trg_campground_review_flags_before_insert
  BEFORE INSERT ON public.campground_review_flags
  FOR EACH ROW
  EXECUTE FUNCTION public.campground_review_flags_before_insert();

COMMENT ON FUNCTION public.campground_review_flags_before_insert() IS
  'Stamp reporter, is_owner_flag, open status; refuse self/hidden; 10/hour rate (#103).';

-- ---------------------------------------------------------------------------
-- Reviews BEFORE write: freeze audit cols; GUC for moderate RPC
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

  -- Moderation only via GUC (set_campground_review_hidden) or trusted writer.
  IF NOT v_trusted AND NOT v_moderate THEN
    NEW.hidden_at := OLD.hidden_at;
    NEW.hidden_by := OLD.hidden_by;
    NEW.hidden_reason := OLD.hidden_reason;
  END IF;

  -- Moderate path: only audit fields may change.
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
  'BEFORE INSERT/UPDATE campground_reviews (L2/#102/#103/#109): force user_id, derive '
  'campground_id, first-name or NULL, check_out < UTC today, set booking_confirmed, '
  'block park owners via campgrounds.owner_id = auth.uid() (DETAIL owner_self_review), '
  'freeze admin non-owner rating/body, trusted-writer anonymize bypass (no GUC), '
  'set edited_at only when the row owner changes rating/body, freeze hidden_* unless '
  'campy.review_moderate GUC (#103 moderation). U0005 = not eligible; U0001 = soft-deleted.';

-- ---------------------------------------------------------------------------
-- Moderator SELECT (incl. hidden) for parks they can moderate
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS campground_reviews_select_moderator ON public.campground_reviews;
CREATE POLICY campground_reviews_select_moderator
  ON public.campground_reviews
  FOR SELECT TO authenticated
  USING (public.can_moderate_campground_reviews(campground_id));

-- Guests no longer UPDATE hidden_at directly — use set_campground_review_hidden.
REVOKE UPDATE (hidden_at) ON TABLE public.campground_reviews FROM authenticated;
GRANT UPDATE (rating, body) ON TABLE public.campground_reviews TO authenticated;

GRANT SELECT (hidden_by, hidden_reason) ON TABLE public.campground_reviews TO authenticated;

-- ---------------------------------------------------------------------------
-- RPCs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.flag_campground_review(
  p_review_id uuid,
  p_reason text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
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
  'Insert a review flag for the caller (#103). INVOKER + RLS/trigger enforce rules.';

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
  v_reason text;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'set_campground_review_hidden requires live authenticated user'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.campground_id
    INTO v_campground_id
  FROM public.campground_reviews AS r
  WHERE r.id = p_review_id;

  IF v_campground_id IS NULL THEN
    RAISE EXCEPTION 'set_campground_review_hidden review not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.can_moderate_campground_reviews(v_campground_id) THEN
    RAISE EXCEPTION 'set_campground_review_hidden permission denied'
      USING ERRCODE = '42501';
  END IF;

  IF p_hide THEN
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
    WHERE r.id = p_review_id;

    UPDATE public.campground_review_flags AS f
    SET status = 'actioned'
    WHERE f.review_id = p_review_id
      AND f.status = 'open';

    PERFORM set_config('campy.review_moderate', '', true);
  ELSE
    PERFORM set_config('campy.review_moderate', '1', true);

    UPDATE public.campground_reviews AS r
    SET
      hidden_at = NULL,
      hidden_by = NULL,
      hidden_reason = NULL,
      updated_at = now()
    WHERE r.id = p_review_id;

    PERFORM set_config('campy.review_moderate', '', true);
  END IF;

  RETURN p_review_id;
END;
$$;

REVOKE ALL ON FUNCTION public.set_campground_review_hidden(uuid, boolean, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_campground_review_hidden(uuid, boolean, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.set_campground_review_hidden(uuid, boolean, text) TO authenticated;

COMMENT ON FUNCTION public.set_campground_review_hidden(uuid, boolean, text) IS
  'Hide/unhide a review for park owner/admin/platform_admin (#103). Sets audit '
  'cols; hide marks open flags actioned. Uses campy.review_moderate GUC.';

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
    AND p_campground_id IS NOT NULL
    AND r.campground_id = p_campground_id;
$$;

REVOKE ALL ON FUNCTION public.my_flagged_review_ids(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.my_flagged_review_ids(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.my_flagged_review_ids(uuid) TO authenticated;

COMMENT ON FUNCTION public.my_flagged_review_ids(uuid) IS
  'Review ids the caller has flagged at a park (#103). Requires non-null park id.';

-- Anonymize: drop reporter's flags (keep hidden_by as historical id).
CREATE OR REPLACE FUNCTION public.anonymize_profile_for_deletion(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_guest_role_id integer;
  v_anon_email text;
  v_pending integer;
  v_cancelled integer;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required'
      USING ERRCODE = '22023';
  END IF;

  IF NOT public._campy_is_trusted_profile_writer() THEN
    RAISE EXCEPTION 'anonymize_profile_for_deletion requires service_role'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('campy_platform_admin_roles'));

  IF EXISTS (
    SELECT 1
    FROM public.profiles AS p
    INNER JOIN public.user_roles AS r ON r.id = p.role_id
    WHERE p.id = p_user_id
      AND r.code = 'platform_admin'
      AND p.deleted_at IS NULL
  ) AND NOT EXISTS (
    SELECT 1
    FROM public.profiles AS p
    INNER JOIN public.user_roles AS r ON r.id = p.role_id
    WHERE p.id IS DISTINCT FROM p_user_id
      AND r.code = 'platform_admin'
      AND p.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'cannot anonymize the last platform_admin'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT r.id
  INTO STRICT v_guest_role_id
  FROM public.user_roles AS r
  WHERE r.code = 'user';

  v_anon_email := public._campy_anonymized_email(p_user_id);

  UPDATE public.profiles AS p
  SET
    full_name = NULL,
    email = v_anon_email,
    default_rig_length = NULL,
    preferred_rig_unit = NULL,
    preferred_site_type_id = NULL,
    notification_preferences = NULL,
    email_booking_updates = true,
    role_id = v_guest_role_id,
    deleted_at = COALESCE(p.deleted_at, now()),
    updated_at = now()
  WHERE p.id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'profile not found'
      USING ERRCODE = 'P0002';
  END IF;

  -- Bookmarks CASCADE on profile delete; explicit clear for soft-delete path.
  DELETE FROM public.campground_bookmarks AS b
  WHERE b.user_id = p_user_id;

  IF to_regclass('public.campground_review_flags') IS NOT NULL THEN
    DELETE FROM public.campground_review_flags AS f
    WHERE f.reporter_id = p_user_id;
  END IF;

  -- Free dates held by abandoned checkouts (#82/#83 review).
  SELECT public._campy_booking_status_id('pending') INTO v_pending;
  SELECT public._campy_booking_status_id('cancelled') INTO v_cancelled;
  IF v_pending IS NOT NULL AND v_cancelled IS NOT NULL THEN
    UPDATE public.bookings AS b
    SET
      status_id = v_cancelled,
      hold_expires_at = NULL,
      pending_since = NULL,
      updated_at = clock_timestamp()
    WHERE b.user_id = p_user_id
      AND b.status_id = v_pending;
  END IF;

  -- Strip review display names so public pages no longer show the name (#102).
  IF to_regclass('public.campground_reviews') IS NOT NULL THEN
    UPDATE public.campground_reviews AS r
    SET
      author_display_name = NULL,
      updated_at = now()
    WHERE r.user_id = p_user_id
      AND r.author_display_name IS NOT NULL;
  END IF;
END;
$$;

COMMENT ON FUNCTION public.anonymize_profile_for_deletion(uuid) IS
  'Soft-delete + strip PII + demote to user; reset email_booking_updates; clear '
  'campground_bookmarks; delete campground_review_flags; cancel open pending '
  'bookings (#80/#82/B6/#103); clear campground_reviews.author_display_name '
  '(#102). service_role only.';

COMMENT ON TABLE public.campground_reviews IS
  'Guest ratings for parks (L2). One review per confirmed booking after UTC '
  'checkout day. Public SELECT: hidden_at IS NULL AND booking_confirmed. Guest '
  'INSERT/UPDATE own (edit forever; edited_at on rating/body change). '
  'Moderation: owner/admin/platform_admin via set_campground_review_hidden '
  '(hidden_at/by/reason). Flags in campground_review_flags (#103). '
  'Owner self-rate blocked; pagination + flagged admin UI + owner reply deferred.';

COMMIT;

-- L2 / PR #102 review round 2: denormalize booking_confirmed (no bookings join
-- in public policy/stats), restore anonymize from pending_since + reviews clear,
-- drop campy.profile_anonymize GUC, match authenticated SELECT to anon, DELETE
-- grant, admin freeze rating/body, btrim newlines. Idempotent.
-- Extends anonymize body from 20261129011331_bookings_pending_since.sql.

BEGIN;

-- ---------------------------------------------------------------------------
-- Denormalized confirmed flag (public policy/stats must not join bookings)
-- ---------------------------------------------------------------------------
ALTER TABLE public.campground_reviews
  ADD COLUMN IF NOT EXISTS booking_confirmed boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.campground_reviews.booking_confirmed IS
  'True while the authorizing booking status is confirmed. Maintained by '
  'BEFORE INSERT (always true) and AFTER UPDATE OF status_id ON bookings. '
  'Public SELECT/stats filter this column so callers need no bookings privilege '
  '(#102 round 2).';

-- Backfill from live booking status (service_role / migration owner).
UPDATE public.campground_reviews AS r
SET booking_confirmed = (
  EXISTS (
    SELECT 1
    FROM public.bookings AS b
    INNER JOIN public.booking_statuses AS bs ON bs.id = b.status_id
    WHERE b.id = r.booking_id
      AND bs.name = 'confirmed'
  )
);

CREATE INDEX IF NOT EXISTS campground_reviews_campground_public_idx
  ON public.campground_reviews (campground_id, created_at DESC)
  WHERE hidden_at IS NULL AND booking_confirmed;

COMMENT ON INDEX public.campground_reviews_campground_public_idx IS
  'Public list/stats: visible + confirmed reviews per park (#102 round 2).';

-- Sync flag when booking status changes (cancel/refund/re-confirm).
CREATE OR REPLACE FUNCTION public.campground_reviews_sync_booking_confirmed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_confirmed_id integer;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status_id IS NOT DISTINCT FROM OLD.status_id THEN
    RETURN NEW;
  END IF;

  v_confirmed_id := public._campy_booking_status_id('confirmed');

  UPDATE public.campground_reviews AS r
  SET
    booking_confirmed = (NEW.status_id IS NOT DISTINCT FROM v_confirmed_id),
    updated_at = now()
  WHERE r.booking_id = NEW.id
    AND r.booking_confirmed IS DISTINCT FROM
      (NEW.status_id IS NOT DISTINCT FROM v_confirmed_id);

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.campground_reviews_sync_booking_confirmed()
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.campground_reviews_sync_booking_confirmed()
  FROM anon;
REVOKE ALL ON FUNCTION public.campground_reviews_sync_booking_confirmed()
  FROM authenticated;

COMMENT ON FUNCTION public.campground_reviews_sync_booking_confirmed() IS
  'AFTER UPDATE OF status_id ON bookings: keep campground_reviews.booking_confirmed '
  'in sync (#102 round 2). SECURITY DEFINER.';

DROP TRIGGER IF EXISTS trg_campground_reviews_sync_booking_confirmed
  ON public.bookings;
CREATE TRIGGER trg_campground_reviews_sync_booking_confirmed
  AFTER UPDATE OF status_id ON public.bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.campground_reviews_sync_booking_confirmed();

-- ---------------------------------------------------------------------------
-- Body CHECK + trigger: btrim spaces/newlines/tabs; trusted-writer bypass
-- ---------------------------------------------------------------------------
ALTER TABLE public.campground_reviews
  DROP CONSTRAINT IF EXISTS campground_reviews_body_chk;

ALTER TABLE public.campground_reviews
  ADD CONSTRAINT campground_reviews_body_chk
  CHECK (
    body IS NULL
    OR (
      body = btrim(body, E' \n\t')
      AND char_length(body) >= 1
      AND char_length(body) <= 2000
      AND body !~ E'[\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    )
  );

COMMENT ON COLUMN public.campground_reviews.body IS
  'Optional trimmed review text (1–2000 chars). Newlines allowed; leading/'
  'trailing space/newline/tab stripped (align parseReviewBody). Other control '
  'chars forbidden (#102 round 2).';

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
    NEW.hidden_at := NULL;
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

  -- UPDATE: lock identity; refresh updated_at
  NEW.id := OLD.id;
  NEW.booking_id := OLD.booking_id;
  NEW.user_id := OLD.user_id;
  NEW.campground_id := OLD.campground_id;
  NEW.created_at := OLD.created_at;
  NEW.updated_at := now();

  -- Sync path from bookings status trigger: only booking_confirmed (+ updated_at)
  -- changes. Guests have no UPDATE grant on booking_confirmed, so a differing
  -- flag with frozen content is the SECURITY DEFINER sync (or trusted writer).
  IF NEW.rating IS DISTINCT FROM OLD.rating
     OR NEW.body IS DISTINCT FROM OLD.body
     OR NEW.hidden_at IS DISTINCT FROM OLD.hidden_at
     OR NEW.author_display_name IS DISTINCT FROM OLD.author_display_name THEN
    -- Content/moderation path: freeze confirmed flag (bookings trigger owns it).
    NEW.booking_confirmed := OLD.booking_confirmed;
  END IF;

  -- Anonymize (trusted writer) may clear author_display_name; guests cannot.
  IF NOT v_trusted AND NOT v_admin THEN
    NEW.author_display_name := OLD.author_display_name;
  END IF;

  -- Guests cannot toggle hidden_at; platform_admin / trusted writer may.
  IF NOT v_trusted AND NOT v_admin THEN
    NEW.hidden_at := OLD.hidden_at;
  END IF;

  -- Admin who is not the row owner may only toggle hidden_at (not rewrite
  -- guest rating/body while the name stays).
  IF v_admin
     AND NOT v_trusted
     AND (v_uid IS DISTINCT FROM OLD.user_id) THEN
    NEW.rating := OLD.rating;
    NEW.body := OLD.body;
  END IF;

  -- Soft-deleted guests cannot edit (anonymize is service_role / trusted).
  -- Skip when this is a booking_confirmed-only sync.
  IF NOT v_trusted
     AND NOT (
       NEW.rating IS NOT DISTINCT FROM OLD.rating
       AND NEW.body IS NOT DISTINCT FROM OLD.body
       AND NEW.hidden_at IS NOT DISTINCT FROM OLD.hidden_at
       AND NEW.author_display_name IS NOT DISTINCT FROM OLD.author_display_name
     )
     AND EXISTS (
       SELECT 1
       FROM public.profiles AS p
       WHERE p.id = OLD.user_id
         AND p.deleted_at IS NOT NULL
     )
     AND NOT v_admin THEN
    RAISE EXCEPTION 'campground_reviews account deleted'
      USING ERRCODE = 'U0001';
  END IF;

  -- After cancel/refund, guests cannot edit content; admin may still hide.
  -- Skip confirmed re-check for booking_confirmed-only sync updates.
  IF NOT v_trusted
     AND NOT v_admin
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

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.campground_reviews_before_write() IS
  'BEFORE INSERT/UPDATE campground_reviews (L2/#102 r2): force user_id, derive '
  'campground_id, first-name or NULL, check_out < UTC today, set booking_confirmed, '
  'freeze admin non-owner rating/body, trusted-writer anonymize bypass (no GUC). '
  'U0005 = not eligible; U0001 = soft-deleted.';

-- ---------------------------------------------------------------------------
-- Stats view: filter denormalized flag only (no bookings join)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.v_campground_review_stats
WITH (security_invoker = true) AS
SELECT
  r.campground_id,
  COUNT(*)::integer AS review_count,
  ROUND(AVG(r.rating)::numeric, 2) AS average_rating
FROM public.campground_reviews AS r
WHERE r.hidden_at IS NULL
  AND r.booking_confirmed
GROUP BY r.campground_id;

COMMENT ON VIEW public.v_campground_review_stats IS
  'Per-park review count + average (L2). Excludes hidden and non-confirmed '
  '(booking_confirmed). security_invoker; no bookings join (#102 round 2).';

REVOKE ALL ON public.v_campground_review_stats FROM PUBLIC;
GRANT SELECT ON public.v_campground_review_stats TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- RLS: public read on denormalized columns only
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS campground_reviews_select_public ON public.campground_reviews;
CREATE POLICY campground_reviews_select_public
  ON public.campground_reviews
  FOR SELECT TO anon, authenticated
  USING (
    hidden_at IS NULL
    AND booking_confirmed
  );

DROP POLICY IF EXISTS campground_reviews_select_own ON public.campground_reviews;
CREATE POLICY campground_reviews_select_own
  ON public.campground_reviews
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

COMMENT ON TABLE public.campground_reviews IS
  'Guest ratings for parks (L2). One review per confirmed booking after UTC '
  'checkout day. Public SELECT: hidden_at IS NULL AND booking_confirmed. Guest '
  'INSERT/UPDATE own; platform_admin UPDATE(hidden_at)/DELETE. Search sort is '
  'A26. Owner self-rate + pagination + full moderation deferred (#102/#103).';

-- ---------------------------------------------------------------------------
-- Column grants: authenticated SELECT matches anon (no user_id / booking_id)
-- ---------------------------------------------------------------------------
REVOKE ALL ON TABLE public.campground_reviews FROM anon, authenticated;

GRANT SELECT (
  id,
  campground_id,
  rating,
  body,
  author_display_name,
  created_at,
  updated_at,
  hidden_at,
  booking_confirmed
) ON TABLE public.campground_reviews TO anon;

GRANT SELECT (
  id,
  campground_id,
  rating,
  body,
  author_display_name,
  created_at,
  updated_at,
  hidden_at,
  booking_confirmed
) ON TABLE public.campground_reviews TO authenticated;

GRANT INSERT (
  campground_id,
  booking_id,
  rating,
  body
) ON TABLE public.campground_reviews TO authenticated;

GRANT UPDATE (
  rating,
  body,
  hidden_at
) ON TABLE public.campground_reviews TO authenticated;

-- platform_admin DELETE policy needs table privilege (#102 round 2).
GRANT DELETE ON TABLE public.campground_reviews TO authenticated;

-- ---------------------------------------------------------------------------
-- Own reviewed booking ids (SECURITY DEFINER — column grants omit booking_id)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.my_reviewed_booking_ids(p_campground_id uuid)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT r.booking_id
  FROM public.campground_reviews AS r
  WHERE r.user_id = (SELECT auth.uid())
    AND (
      p_campground_id IS NULL
      OR r.campground_id = p_campground_id
    );
$$;

REVOKE ALL ON FUNCTION public.my_reviewed_booking_ids(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.my_reviewed_booking_ids(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.my_reviewed_booking_ids(uuid) TO authenticated;

COMMENT ON FUNCTION public.my_reviewed_booking_ids(uuid) IS
  'Booking ids the caller already reviewed for a park (or all parks if null). '
  'SECURITY DEFINER so authenticated SELECT need not grant booking_id (#102 r2).';

-- ---------------------------------------------------------------------------
-- Anonymize: extend live body (B6 20261206013509 + pending_since) with review
-- display-name clear. No campy.profile_anonymize GUC — trusted writer covers
-- email/locks. Do NOT regress email_booking_updates / bookmarks DELETE.
-- ---------------------------------------------------------------------------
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

  -- Whole delete-account flow (Auth ban + scrub) must be one server path.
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

  -- Trusted-writer path covers email; no GUC needed.
  -- Keep in sync with grant_profiles_authenticated_update_allowlist editable cols
  -- (+ email). New PII columns on profiles must be NULLed here.
  UPDATE public.profiles AS p
  SET
    full_name = NULL,
    email = v_anon_email,
    default_rig_length = NULL,
    preferred_rig_unit = NULL,
    preferred_site_type_id = NULL,
    notification_preferences = NULL,
    -- NOT NULL DEFAULT true: reset to default (cannot NULL). Same as a fresh signup.
    email_booking_updates = true,
    role_id = v_guest_role_id,
    deleted_at = COALESCE(p.deleted_at, now()),
    updated_at = now()
  WHERE p.id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'profile not found'
      USING ERRCODE = 'P0002';
  END IF;

  -- Bookmarks CASCADE on profile delete; explicit clear for soft-delete path (B6).
  DELETE FROM public.campground_bookmarks AS b
  WHERE b.user_id = p_user_id;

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
  UPDATE public.campground_reviews AS r
  SET
    author_display_name = NULL,
    updated_at = now()
  WHERE r.user_id = p_user_id
    AND r.author_display_name IS NOT NULL;
END;
$$;

COMMENT ON FUNCTION public.anonymize_profile_for_deletion(uuid) IS
  'Soft-delete + strip PII + demote to user; reset email_booking_updates; clear '
  'campground_bookmarks; cancel open pending bookings (#80/#82/B6); clear '
  'campground_reviews.author_display_name (#102). service_role only. Extends '
  'live body after 20261206013509. New profiles PII columns must be cleared here. '
  'Last-admin guard excludes soft-deleted profiles.';

COMMIT;

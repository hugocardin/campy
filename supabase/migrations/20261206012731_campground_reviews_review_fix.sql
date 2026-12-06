-- L2 / PR #102 review: newlines in body, privacy grants, nullable display
-- name, hidden_at, stricter checkout, confirmed-only public reads, anonymize.
-- Idempotent.

BEGIN;

-- ---------------------------------------------------------------------------
-- Body CHECK: allow \n / \r; forbid other control chars (align TS + UI)
-- ---------------------------------------------------------------------------
ALTER TABLE public.campground_reviews
  DROP CONSTRAINT IF EXISTS campground_reviews_body_chk;

ALTER TABLE public.campground_reviews
  ADD CONSTRAINT campground_reviews_body_chk
  CHECK (
    body IS NULL
    OR (
      body = btrim(body)
      AND char_length(body) >= 1
      AND char_length(body) <= 2000
      AND body !~ E'[\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    )
  );

COMMENT ON COLUMN public.campground_reviews.body IS
  'Optional trimmed review text (1–2000 chars). Newlines allowed; other '
  'control chars forbidden (L2 / #102 review).';

-- ---------------------------------------------------------------------------
-- author_display_name: nullable (NULL → translated "Guest" in UI)
-- ---------------------------------------------------------------------------
ALTER TABLE public.campground_reviews
  ALTER COLUMN author_display_name DROP NOT NULL;

ALTER TABLE public.campground_reviews
  DROP CONSTRAINT IF EXISTS campground_reviews_author_display_name_chk;

ALTER TABLE public.campground_reviews
  ADD CONSTRAINT campground_reviews_author_display_name_chk
  CHECK (
    author_display_name IS NULL
    OR (
      author_display_name = btrim(author_display_name)
      AND char_length(author_display_name) >= 1
      AND char_length(author_display_name) <= 120
      AND author_display_name !~ '[[:cntrl:]]'::text
    )
  );

COMMENT ON COLUMN public.campground_reviews.author_display_name IS
  'First-name snapshot at write (or NULL). Cleared on anonymize. UI shows '
  'translated Guest when NULL (#102 review).';

-- ---------------------------------------------------------------------------
-- Cheap moderation: hidden_at (NULL = public)
-- ---------------------------------------------------------------------------
ALTER TABLE public.campground_reviews
  ADD COLUMN IF NOT EXISTS hidden_at timestamptz;

COMMENT ON COLUMN public.campground_reviews.hidden_at IS
  'When set, review is hidden from public list/stats. platform_admin only. '
  'Full moderation/owner reply deferred (#102).';

-- ---------------------------------------------------------------------------
-- BEFORE write: first-name only, NULL Guest, check_out < UTC today,
-- re-check confirmed on UPDATE, normalize newlines in body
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

    -- Strict: checkout morning must be before UTC today (not same-day).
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

    -- First whitespace-separated token only (less PII than full name).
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
      NEW.body := NULLIF(btrim(NEW.body), '');
    END IF;

    RETURN NEW;
  END IF;

  -- UPDATE: lock identity; refresh updated_at; re-check confirmed booking
  NEW.id := OLD.id;
  NEW.booking_id := OLD.booking_id;
  NEW.user_id := OLD.user_id;
  NEW.campground_id := OLD.campground_id;
  NEW.created_at := OLD.created_at;
  NEW.updated_at := now();

  -- Anonymize (GUC) may clear author_display_name; guests cannot change it.
  IF current_setting('campy.profile_anonymize', true) IS DISTINCT FROM '1'
     AND NOT (SELECT public.is_platform_admin()) THEN
    NEW.author_display_name := OLD.author_display_name;
  END IF;

  -- Guests cannot toggle hidden_at; platform_admin / anonymize may.
  IF current_setting('campy.profile_anonymize', true) IS DISTINCT FROM '1'
     AND NOT (SELECT public.is_platform_admin()) THEN
    NEW.hidden_at := OLD.hidden_at;
  END IF;

  -- Soft-deleted guests cannot edit (anonymize itself is service_role + GUC).
  IF current_setting('campy.profile_anonymize', true) IS DISTINCT FROM '1'
     AND EXISTS (
       SELECT 1
       FROM public.profiles AS p
       WHERE p.id = OLD.user_id
         AND p.deleted_at IS NOT NULL
     )
     AND NOT (SELECT public.is_platform_admin()) THEN
    RAISE EXCEPTION 'campground_reviews account deleted'
      USING ERRCODE = 'U0001';
  END IF;

  -- After cancel/refund, guests cannot edit; admin may still hide.
  IF current_setting('campy.profile_anonymize', true) IS DISTINCT FROM '1'
     AND NOT (SELECT public.is_platform_admin()) THEN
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
    NEW.body := NULLIF(btrim(NEW.body), '');
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.campground_reviews_before_write() IS
  'BEFORE INSERT/UPDATE campground_reviews (L2/#102): force user_id, derive '
  'campground_id, first-name snapshot or NULL, check_out < UTC today, re-check '
  'confirmed on guest UPDATE. U0005 = not eligible; U0001 = soft-deleted.';

-- ---------------------------------------------------------------------------
-- Stats view: exclude hidden; only confirmed bookings
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.v_campground_review_stats
WITH (security_invoker = true) AS
SELECT
  r.campground_id,
  COUNT(*)::integer AS review_count,
  ROUND(AVG(r.rating)::numeric, 2) AS average_rating
FROM public.campground_reviews AS r
INNER JOIN public.bookings AS b ON b.id = r.booking_id
INNER JOIN public.booking_statuses AS bs ON bs.id = b.status_id
WHERE r.hidden_at IS NULL
  AND bs.name = 'confirmed'
GROUP BY r.campground_id;

COMMENT ON VIEW public.v_campground_review_stats IS
  'Per-park review count + average (L2). Excludes hidden rows and reviews whose '
  'booking is no longer confirmed (#102). security_invoker. A26 may join later.';

REVOKE ALL ON public.v_campground_review_stats FROM PUBLIC;
GRANT SELECT ON public.v_campground_review_stats TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- RLS: public read only visible + confirmed; drop ineffective admin INSERT
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS campground_reviews_select_public ON public.campground_reviews;
CREATE POLICY campground_reviews_select_public
  ON public.campground_reviews
  FOR SELECT TO anon, authenticated
  USING (
    hidden_at IS NULL
    AND EXISTS (
      SELECT 1
      FROM public.bookings AS b
      INNER JOIN public.booking_statuses AS bs ON bs.id = b.status_id
      WHERE b.id = campground_reviews.booking_id
        AND bs.name = 'confirmed'
    )
  );

-- Own rows (incl. after cancel) so guest can see "already reviewed" privately
DROP POLICY IF EXISTS campground_reviews_select_own ON public.campground_reviews;
CREATE POLICY campground_reviews_select_own
  ON public.campground_reviews
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS campground_reviews_insert_platform_admin
  ON public.campground_reviews;

COMMENT ON TABLE public.campground_reviews IS
  'Guest ratings for parks (L2). One review per confirmed booking after UTC '
  'checkout day. Public SELECT omits hidden / non-confirmed. Guest INSERT/UPDATE '
  'own; platform_admin UPDATE/DELETE (hide). Search sort is A26. Owner self-rate '
  'and full moderation deferred (#102).';

-- ---------------------------------------------------------------------------
-- Column grants: anon cannot read user_id / booking_id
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
  hidden_at
) ON TABLE public.campground_reviews TO anon;

GRANT SELECT (
  id,
  campground_id,
  booking_id,
  user_id,
  rating,
  body,
  author_display_name,
  created_at,
  updated_at,
  hidden_at
) ON TABLE public.campground_reviews TO authenticated;

GRANT INSERT (
  campground_id,
  booking_id,
  rating,
  body
) ON TABLE public.campground_reviews TO authenticated;

-- Guests update rating/body; platform_admin may also set hidden_at (trigger
-- freezes hidden_at for non-admins).
GRANT UPDATE (
  rating,
  body,
  hidden_at
) ON TABLE public.campground_reviews TO authenticated;

-- ---------------------------------------------------------------------------
-- Anonymize: clear review display names for the deleted profile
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

  PERFORM set_config('campy.profile_anonymize', '1', true);

  UPDATE public.profiles AS p
  SET
    full_name = NULL,
    email = v_anon_email,
    default_rig_length = NULL,
    preferred_rig_unit = NULL,
    preferred_site_type_id = NULL,
    notification_preferences = NULL,
    bookmarked_campgrounds = NULL,
    role_id = v_guest_role_id,
    deleted_at = COALESCE(p.deleted_at, now()),
    updated_at = now()
  WHERE p.id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'profile not found'
      USING ERRCODE = 'P0002';
  END IF;

  -- Strip review display names so public pages no longer show the name (#102).
  UPDATE public.campground_reviews AS r
  SET
    author_display_name = NULL,
    updated_at = now()
  WHERE r.user_id = p_user_id
    AND r.author_display_name IS NOT NULL;

  PERFORM set_config('campy.profile_anonymize', '', true);
END;
$$;

COMMENT ON FUNCTION public.anonymize_profile_for_deletion(uuid) IS
  'Soft-delete + strip PII + demote to user (#80). Also clears '
  'campground_reviews.author_display_name (#102). service_role only.';

COMMIT;

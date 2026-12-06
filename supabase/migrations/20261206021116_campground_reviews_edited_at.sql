-- Guest edit UI (#103): edited_at for content edits only (not updated_at).
-- Trigger-owned; SELECT grant for public "Edited" label; review-id RPC for
-- loading own rows without granting user_id (select_own + id filter).
-- Keeps direct campgrounds.owner_id EXISTS guard from 20261206021100 (#109).

BEGIN;

ALTER TABLE public.campground_reviews
  ADD COLUMN IF NOT EXISTS edited_at timestamptz;

COMMENT ON COLUMN public.campground_reviews.edited_at IS
  'Set by BEFORE trigger only when the row owner changes rating or body. '
  'NULL = never guest-edited. Not updated_at (admin hide / anonymize / '
  'booking_confirmed sync also bump updated_at). Editing stays open forever (#103).';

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
    NEW.edited_at := NULL;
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

    -- Park owners cannot review their own park (#103 / #109).
    -- Direct owner_id check (same as 20261206021100); keep with edited_at.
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

  -- UPDATE: lock identity; refresh updated_at
  NEW.id := OLD.id;
  NEW.booking_id := OLD.booking_id;
  NEW.user_id := OLD.user_id;
  NEW.campground_id := OLD.campground_id;
  NEW.created_at := OLD.created_at;
  NEW.updated_at := now();
  -- Default: preserve edited_at (clients have no UPDATE grant on it).
  NEW.edited_at := OLD.edited_at;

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

  -- Guest content edit only: bump edited_at when the row owner changes
  -- rating/body (after normalize + freezes). Admin hide, anonymize, and
  -- booking_confirmed sync leave edited_at alone (#103).
  IF NOT v_trusted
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
  'set edited_at only when the row owner changes rating/body. '
  'U0005 = not eligible; U0001 = soft-deleted.';

-- Public list "Edited" label needs the column (still no user_id / booking_id).
GRANT SELECT (edited_at) ON TABLE public.campground_reviews TO anon;
GRANT SELECT (edited_at) ON TABLE public.campground_reviews TO authenticated;

-- Own review ids (SECURITY DEFINER — column grants omit user_id).
-- Callers then SELECT those rows (select_own / select_public) for the edit form.
CREATE OR REPLACE FUNCTION public.my_campground_review_ids(p_campground_id uuid)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT r.id
  FROM public.campground_reviews AS r
  WHERE r.user_id = (SELECT auth.uid())
    AND (
      p_campground_id IS NULL
      OR r.campground_id = p_campground_id
    );
$$;

REVOKE ALL ON FUNCTION public.my_campground_review_ids(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.my_campground_review_ids(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.my_campground_review_ids(uuid) TO authenticated;

COMMENT ON FUNCTION public.my_campground_review_ids(uuid) IS
  'Review ids the caller owns for a park (or all parks if null). SECURITY '
  'DEFINER so authenticated SELECT need not grant user_id (#103 edit UI).';

COMMENT ON TABLE public.campground_reviews IS
  'Guest ratings for parks (L2). One review per confirmed booking after UTC '
  'checkout day. Public SELECT: hidden_at IS NULL AND booking_confirmed. Guest '
  'INSERT/UPDATE own (edit forever; edited_at on rating/body change). '
  'platform_admin UPDATE(hidden_at)/DELETE. Search sort is A26. Owner self-rate '
  'blocked; pagination + full moderation deferred (#102/#103).';

COMMIT;

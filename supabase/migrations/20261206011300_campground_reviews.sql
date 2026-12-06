-- L2: Campground reviews / ratings (schema + RLS + aggregate view).
-- Guests write one review per confirmed stay after checkout (UTC).
-- Aggregate view feeds park detail averages; search sort-by-rating is A26.
-- Idempotent.

BEGIN;

-- ---------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.campground_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campground_id uuid NOT NULL REFERENCES public.campgrounds (id) ON DELETE CASCADE,
  booking_id uuid NOT NULL REFERENCES public.bookings (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.profiles (id) ON DELETE RESTRICT,
  rating smallint NOT NULL,
  body text,
  author_display_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT campground_reviews_rating_chk
    CHECK (rating >= 1 AND rating <= 5),
  CONSTRAINT campground_reviews_body_chk
    CHECK (
      body IS NULL
      OR (
        body = btrim(body)
        AND char_length(body) >= 1
        AND char_length(body) <= 2000
        AND body !~ '[[:cntrl:]]'::text
      )
    ),
  CONSTRAINT campground_reviews_author_display_name_chk
    CHECK (
      author_display_name = btrim(author_display_name)
      AND char_length(author_display_name) >= 1
      AND char_length(author_display_name) <= 120
      AND author_display_name !~ '[[:cntrl:]]'::text
    ),
  CONSTRAINT campground_reviews_booking_unique UNIQUE (booking_id)
);

COMMENT ON TABLE public.campground_reviews IS
  'Guest ratings for parks (L2). One review per confirmed booking after UTC '
  'checkout. Public SELECT; guest INSERT/UPDATE own rows; platform_admin CRUD. '
  'Search sort-by-rating is A26 (not this migration).';

COMMENT ON COLUMN public.campground_reviews.booking_id IS
  'Confirmed stay that authorizes the review. UNIQUE — one review per booking.';

COMMENT ON COLUMN public.campground_reviews.rating IS
  'Integer stars 1–5.';

COMMENT ON COLUMN public.campground_reviews.body IS
  'Optional trimmed review text (1–2000 chars, no control chars). NULL = rating only.';

COMMENT ON COLUMN public.campground_reviews.author_display_name IS
  'Display name snapshot at write time (profiles.full_name or Guest). Survives anonymize.';

CREATE INDEX IF NOT EXISTS campground_reviews_campground_created_idx
  ON public.campground_reviews (campground_id, created_at DESC);

COMMENT ON INDEX public.campground_reviews_campground_created_idx IS
  'List recent reviews per park (L2 guest UI).';

CREATE INDEX IF NOT EXISTS campground_reviews_user_campground_idx
  ON public.campground_reviews (user_id, campground_id);

COMMENT ON INDEX public.campground_reviews_user_campground_idx IS
  'Guest own reviews for a park (edit / eligibility checks).';

-- ---------------------------------------------------------------------------
-- BEFORE write: stamp identity, derive campground, validate booking eligibility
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
  v_display text;
  v_today date := (timezone('utc', now()))::date;
BEGIN
  v_uid := (SELECT auth.uid());

  IF TG_OP = 'INSERT' THEN
    IF v_uid IS NULL THEN
      RAISE EXCEPTION 'campground_reviews require authenticated user'
        USING ERRCODE = '42501';
    END IF;

    NEW.user_id := v_uid;
    NEW.created_at := now();
    NEW.updated_at := now();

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

    v_confirmed_id := public._campy_booking_status_id('confirmed');
    IF v_booking.status_id IS DISTINCT FROM v_confirmed_id THEN
      RAISE EXCEPTION 'campground_reviews booking not confirmed'
        USING ERRCODE = 'U0005',
              DETAIL = 'not_confirmed';
    END IF;

    IF v_booking.check_out > v_today THEN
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

    -- Clients may omit campground_id; always derive from the booking's site.
    NEW.campground_id := v_site_campground;

    SELECT NULLIF(btrim(p.full_name), '')
      INTO v_profile_name
    FROM public.profiles AS p
    WHERE p.id = v_uid;

    v_display := COALESCE(v_profile_name, 'Guest');
    IF char_length(v_display) > 120 THEN
      v_display := left(v_display, 120);
    END IF;
    NEW.author_display_name := v_display;

    IF NEW.body IS NOT NULL THEN
      NEW.body := NULLIF(btrim(NEW.body), '');
    END IF;

    RETURN NEW;
  END IF;

  -- UPDATE: lock identity / booking / campground; refresh updated_at
  NEW.id := OLD.id;
  NEW.booking_id := OLD.booking_id;
  NEW.user_id := OLD.user_id;
  NEW.campground_id := OLD.campground_id;
  NEW.author_display_name := OLD.author_display_name;
  NEW.created_at := OLD.created_at;
  NEW.updated_at := now();

  IF NEW.body IS NOT NULL THEN
    NEW.body := NULLIF(btrim(NEW.body), '');
  END IF;

  -- Soft-deleted accounts cannot edit
  IF EXISTS (
    SELECT 1
    FROM public.profiles AS p
    WHERE p.id = OLD.user_id
      AND p.deleted_at IS NOT NULL
  ) AND NOT (SELECT public.is_platform_admin()) THEN
    RAISE EXCEPTION 'campground_reviews account deleted'
      USING ERRCODE = 'U0001';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.campground_reviews_before_write() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.campground_reviews_before_write() FROM anon;
REVOKE ALL ON FUNCTION public.campground_reviews_before_write() FROM authenticated;

COMMENT ON FUNCTION public.campground_reviews_before_write() IS
  'BEFORE INSERT/UPDATE campground_reviews (L2): force user_id, derive '
  'campground_id from confirmed booking after UTC checkout, snapshot author name. '
  'U0005 = not eligible; U0001 = soft-deleted profile.';

DROP TRIGGER IF EXISTS trg_campground_reviews_before_write
  ON public.campground_reviews;
CREATE TRIGGER trg_campground_reviews_before_write
  BEFORE INSERT OR UPDATE ON public.campground_reviews
  FOR EACH ROW
  EXECUTE FUNCTION public.campground_reviews_before_write();

-- ---------------------------------------------------------------------------
-- Aggregate view (security_invoker — RLS on base table applies)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.v_campground_review_stats
WITH (security_invoker = true) AS
SELECT
  r.campground_id,
  COUNT(*)::integer AS review_count,
  ROUND(AVG(r.rating)::numeric, 2) AS average_rating
FROM public.campground_reviews AS r
GROUP BY r.campground_id;

COMMENT ON VIEW public.v_campground_review_stats IS
  'Per-park review count + average rating (L2). security_invoker. '
  'A26 may join this into search RPCs later — not wired here.';

REVOKE ALL ON public.v_campground_review_stats FROM PUBLIC;
GRANT SELECT ON public.v_campground_review_stats TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- RLS + grants
-- ---------------------------------------------------------------------------
ALTER TABLE public.campground_reviews ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'campground_reviews'
  LOOP
    EXECUTE format(
      'DROP POLICY IF EXISTS %I ON public.campground_reviews',
      pol.policyname
    );
  END LOOP;
END $$;

-- Public read (guest detail + future search cards)
CREATE POLICY campground_reviews_select_public
  ON public.campground_reviews
  FOR SELECT TO anon, authenticated
  USING (true);

-- Guest write own
CREATE POLICY campground_reviews_insert_own
  ON public.campground_reviews
  FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));

CREATE POLICY campground_reviews_update_own
  ON public.campground_reviews
  FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

-- Platform admin full CRUD
CREATE POLICY campground_reviews_select_platform_admin
  ON public.campground_reviews
  FOR SELECT TO authenticated
  USING ((SELECT public.is_platform_admin()));

CREATE POLICY campground_reviews_insert_platform_admin
  ON public.campground_reviews
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_platform_admin()));

CREATE POLICY campground_reviews_update_platform_admin
  ON public.campground_reviews
  FOR UPDATE TO authenticated
  USING ((SELECT public.is_platform_admin()))
  WITH CHECK ((SELECT public.is_platform_admin()));

CREATE POLICY campground_reviews_delete_platform_admin
  ON public.campground_reviews
  FOR DELETE TO authenticated
  USING ((SELECT public.is_platform_admin()));

REVOKE ALL ON TABLE public.campground_reviews FROM anon, authenticated;
GRANT SELECT ON TABLE public.campground_reviews TO anon, authenticated;
GRANT INSERT, UPDATE ON TABLE public.campground_reviews TO authenticated;

COMMIT;

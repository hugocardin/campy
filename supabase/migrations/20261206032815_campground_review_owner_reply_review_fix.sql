-- L2.5 review-fix (#118): owner_replied_by audit; park-owner-only write;
-- booking_confirmed required; Unicode-space-safe normalize; return campground_id;
-- drop redundant before_write branches. Admin/platform_admin reply-as-park deferred.
-- Follow-up only — leave 31901 untouched. Leave #103 open.

BEGIN;

-- ---------------------------------------------------------------------------
-- owner_replied_by (no public SELECT grant)
-- ---------------------------------------------------------------------------
ALTER TABLE public.campground_reviews
  ADD COLUMN IF NOT EXISTS owner_replied_by uuid
    REFERENCES public.profiles (id) ON DELETE SET NULL;

ALTER TABLE public.campground_reviews
  DROP CONSTRAINT IF EXISTS campground_reviews_owner_reply_chk;

ALTER TABLE public.campground_reviews
  ADD CONSTRAINT campground_reviews_owner_reply_chk
  CHECK (
    owner_reply IS NULL
    OR (
      owner_reply = btrim(owner_reply)
      AND char_length(owner_reply) >= 1
      AND char_length(owner_reply) <= 2000
      AND owner_reply !~ E'[\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
      AND owner_reply ~ '[^[:space:]]'
    )
  );

ALTER TABLE public.campground_reviews
  DROP CONSTRAINT IF EXISTS campground_reviews_owner_reply_pair_chk;

ALTER TABLE public.campground_reviews
  ADD CONSTRAINT campground_reviews_owner_reply_pair_chk
  CHECK (
    (
      owner_reply IS NULL
      AND owner_replied_at IS NULL
      AND owner_replied_by IS NULL
    )
    OR (
      owner_reply IS NOT NULL
      AND owner_replied_at IS NOT NULL
      AND owner_replied_by IS NOT NULL
    )
  );

COMMENT ON COLUMN public.campground_reviews.owner_replied_by IS
  'profiles.id of who last set owner_reply (park owner for V1). No anon/'
  'authenticated SELECT grant. Admin reply-as-park deferred (#103 L2.5).';

-- Ensure no public grant even if something granted earlier
REVOKE ALL (owner_replied_by) ON TABLE public.campground_reviews FROM PUBLIC;
REVOKE ALL (owner_replied_by) ON TABLE public.campground_reviews FROM anon;
REVOKE ALL (owner_replied_by) ON TABLE public.campground_reviews FROM authenticated;

-- ---------------------------------------------------------------------------
-- Normalize owner_reply text (CRLF + Unicode spaces → empty → NULL)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._campy_normalize_owner_reply(p_reply text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v text := p_reply;
BEGIN
  IF v IS NULL THEN
    RETURN NULL;
  END IF;

  v := replace(v, E'\r\n', E'\n');
  v := replace(v, E'\r', E'\n');
  -- NBSP and other Zs / line separators → regular space (keep LF)
  v := regexp_replace(
    v,
    U&'[\00A0\1680\2000-\200A\2028\2029\202F\205F\3000]',
    ' ',
    'g'
  );
  v := NULLIF(btrim(v, E' \n\t'), '');

  IF v IS NOT NULL AND v !~ '[^[:space:]]' THEN
    RETURN NULL;
  END IF;

  RETURN v;
END;
$$;

REVOKE ALL ON FUNCTION public._campy_normalize_owner_reply(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_normalize_owner_reply(text) FROM anon;
REVOKE ALL ON FUNCTION public._campy_normalize_owner_reply(text) FROM authenticated;

COMMENT ON FUNCTION public._campy_normalize_owner_reply(text) IS
  'Normalize owner_reply: CRLF→LF, Unicode spaces→space, trim; empty/NBSP-only '
  '→ NULL. Internal helper for L2.5 (#118 review).';

-- ---------------------------------------------------------------------------
-- before_write: park-owner-only reply GUC; freeze owner_replied_by; drop
-- redundant hide↔ reply freeze branches; Unicode-normalize reply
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
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.campground_reviews_before_write() IS
  'BEFORE INSERT/UPDATE campground_reviews (L2/#102/#103/#109/#115/L2.5): force '
  'user_id, derive campground_id, first-name or NULL, check_out < UTC today, '
  'set booking_confirmed, block park owners via campgrounds.owner_id, freeze '
  'admin non-owner rating/body, trusted-writer anonymize bypass, edited_at on '
  'author rating/body change, freeze hidden_* unless campy.review_moderate + '
  'can_moderate, freeze owner_reply* unless campy.review_owner_reply + '
  'is_campground_park_owner (admin reply-as-park deferred). '
  'U0005 = not eligible; U0001 = soft-deleted.';

-- ---------------------------------------------------------------------------
-- RPC: park owner only; booking_confirmed; return campground_id
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.set_campground_review_owner_reply(uuid, text);

CREATE FUNCTION public.set_campground_review_owner_reply(
  p_review_id uuid,
  p_reply text DEFAULT NULL
)
RETURNS TABLE (id uuid, campground_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_campground_id uuid;
  v_booking_confirmed boolean;
  v_reply text;
  v_updated integer;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'set_campground_review_owner_reply requires live authenticated user'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.campground_id, r.booking_confirmed
    INTO v_campground_id, v_booking_confirmed
  FROM public.campground_reviews AS r
  WHERE r.id = p_review_id
  FOR UPDATE;

  IF v_campground_id IS NULL THEN
    RAISE EXCEPTION 'set_campground_review_owner_reply review not found'
      USING ERRCODE = 'P0002';
  END IF;

  -- V1: park owner only. admin/platform_admin reply-as-park deferred (#103).
  IF NOT public.is_campground_park_owner(v_campground_id) THEN
    RAISE EXCEPTION 'set_campground_review_owner_reply permission denied'
      USING ERRCODE = '42501';
  END IF;

  IF NOT v_booking_confirmed THEN
    RAISE EXCEPTION 'set_campground_review_owner_reply booking not confirmed'
      USING ERRCODE = 'U0005',
            DETAIL = 'not_confirmed';
  END IF;

  v_reply := public._campy_normalize_owner_reply(p_reply);

  PERFORM set_config('campy.review_owner_reply', '1', true);

  IF v_reply IS NULL THEN
    UPDATE public.campground_reviews AS r
    SET
      owner_reply = NULL,
      owner_replied_at = NULL,
      owner_replied_by = NULL,
      updated_at = now()
    WHERE r.id = p_review_id;
  ELSE
    UPDATE public.campground_reviews AS r
    SET
      owner_reply = v_reply,
      owner_replied_at = now(),
      owner_replied_by = v_uid,
      updated_at = now()
    WHERE r.id = p_review_id;
  END IF;

  GET DIAGNOSTICS v_updated = ROW_COUNT;

  PERFORM set_config('campy.review_owner_reply', '', true);

  IF v_updated = 0 THEN
    RAISE EXCEPTION 'set_campground_review_owner_reply review not found'
      USING ERRCODE = 'P0002';
  END IF;

  RETURN QUERY SELECT p_review_id, v_campground_id;
END;
$$;

REVOKE ALL ON FUNCTION public.set_campground_review_owner_reply(uuid, text)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_campground_review_owner_reply(uuid, text)
  FROM anon;
GRANT EXECUTE ON FUNCTION public.set_campground_review_owner_reply(uuid, text)
  TO authenticated;

COMMENT ON FUNCTION public.set_campground_review_owner_reply(uuid, text) IS
  'Set/clear one public owner_reply (#103 L2.5 / #118). Park owner only '
  '(campgrounds.owner_id); admin/platform_admin reply-as-park deferred. '
  'Requires booking_confirmed. Returns (id, campground_id). Hidden reviews '
  'allowed (not yet guest-visible until unhide). Unicode-space-safe. '
  'SECURITY DEFINER + campy.review_owner_reply GUC.';

COMMIT;

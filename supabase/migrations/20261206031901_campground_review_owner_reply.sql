-- #103 leftover: one public owner reply per campground review (L2.5).
-- Columns owner_reply + owner_replied_at; park owner / admin / platform_admin
-- via SECURITY DEFINER RPC. Does not finish #103 (admin flag queue separate).
-- Follow-up only — leave prior migrations untouched.

BEGIN;

-- ---------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------
ALTER TABLE public.campground_reviews
  ADD COLUMN IF NOT EXISTS owner_reply text;

ALTER TABLE public.campground_reviews
  ADD COLUMN IF NOT EXISTS owner_replied_at timestamptz;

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
    )
  );

ALTER TABLE public.campground_reviews
  DROP CONSTRAINT IF EXISTS campground_reviews_owner_reply_pair_chk;

ALTER TABLE public.campground_reviews
  ADD CONSTRAINT campground_reviews_owner_reply_pair_chk
  CHECK (
    (owner_reply IS NULL AND owner_replied_at IS NULL)
    OR (owner_reply IS NOT NULL AND owner_replied_at IS NOT NULL)
  );

COMMENT ON COLUMN public.campground_reviews.owner_reply IS
  'One public park response per review (1–2000). NULL = no reply (#103 L2.5).';

COMMENT ON COLUMN public.campground_reviews.owner_replied_at IS
  'When owner_reply was last set/changed. Cleared with owner_reply (#103 L2.5).';

GRANT SELECT (owner_reply, owner_replied_at) ON TABLE public.campground_reviews
  TO anon;
GRANT SELECT (owner_reply, owner_replied_at) ON TABLE public.campground_reviews
  TO authenticated;
-- No UPDATE grant — writes only via set_campground_review_owner_reply.

-- ---------------------------------------------------------------------------
-- before_write: freeze owner_reply unless campy.review_owner_reply GUC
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
     OR NEW.owner_replied_at IS DISTINCT FROM OLD.owner_replied_at THEN
    NEW.booking_confirmed := OLD.booking_confirmed;
  END IF;

  IF NOT v_trusted AND NOT v_admin THEN
    NEW.author_display_name := OLD.author_display_name;
  END IF;

  -- GUC alone is not enough — must also be a park moderator (#115 / L2.5).
  IF (v_moderate OR v_owner_reply)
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

  IF NOT v_trusted AND NOT v_owner_reply THEN
    NEW.owner_reply := OLD.owner_reply;
    NEW.owner_replied_at := OLD.owner_replied_at;
  END IF;

  IF (v_moderate OR v_owner_reply) AND NOT v_trusted THEN
    NEW.rating := OLD.rating;
    NEW.body := OLD.body;
    NEW.author_display_name := OLD.author_display_name;
    NEW.edited_at := OLD.edited_at;
  END IF;

  -- Hide path must not touch owner reply; reply path must not touch hide.
  IF v_moderate AND NOT v_trusted AND NOT v_owner_reply THEN
    NEW.owner_reply := OLD.owner_reply;
    NEW.owner_replied_at := OLD.owner_replied_at;
  END IF;

  IF v_owner_reply AND NOT v_trusted AND NOT v_moderate THEN
    NEW.hidden_at := OLD.hidden_at;
    NEW.hidden_by := OLD.hidden_by;
    NEW.hidden_reason := OLD.hidden_reason;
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
    NEW.owner_reply := replace(NEW.owner_reply, E'\r\n', E'\n');
    NEW.owner_reply := replace(NEW.owner_reply, E'\r', E'\n');
    NEW.owner_reply := NULLIF(btrim(NEW.owner_reply, E' \n\t'), '');
  END IF;

  -- Stamp / clear replied_at with the reply text (RPC also sets; defense in depth).
  IF v_owner_reply AND NOT v_trusted THEN
    IF NEW.owner_reply IS NULL THEN
      NEW.owner_replied_at := NULL;
    ELSIF NEW.owner_reply IS DISTINCT FROM OLD.owner_reply THEN
      NEW.owner_replied_at := now();
    ELSE
      NEW.owner_replied_at := OLD.owner_replied_at;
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
  'owner rating/body change, freeze hidden_* unless campy.review_moderate GUC '
  'AND can_moderate, freeze owner_reply unless campy.review_owner_reply GUC '
  'AND can_moderate. U0005 = not eligible; U0001 = soft-deleted.';

-- ---------------------------------------------------------------------------
-- RPC: set / clear one public owner reply
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_campground_review_owner_reply(
  p_review_id uuid,
  p_reply text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_campground_id uuid;
  v_reply text;
  v_updated integer;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'set_campground_review_owner_reply requires live authenticated user'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.campground_id
    INTO v_campground_id
  FROM public.campground_reviews AS r
  WHERE r.id = p_review_id
  FOR UPDATE;

  IF v_campground_id IS NULL THEN
    RAISE EXCEPTION 'set_campground_review_owner_reply review not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.can_moderate_campground_reviews(v_campground_id) THEN
    RAISE EXCEPTION 'set_campground_review_owner_reply permission denied'
      USING ERRCODE = '42501';
  END IF;

  v_reply := p_reply;
  IF v_reply IS NOT NULL THEN
    v_reply := replace(v_reply, E'\r\n', E'\n');
    v_reply := replace(v_reply, E'\r', E'\n');
    v_reply := NULLIF(btrim(v_reply, E' \n\t'), '');
  END IF;

  PERFORM set_config('campy.review_owner_reply', '1', true);

  IF v_reply IS NULL THEN
    UPDATE public.campground_reviews AS r
    SET
      owner_reply = NULL,
      owner_replied_at = NULL,
      updated_at = now()
    WHERE r.id = p_review_id;
  ELSE
    UPDATE public.campground_reviews AS r
    SET
      owner_reply = v_reply,
      owner_replied_at = now(),
      updated_at = now()
    WHERE r.id = p_review_id;
  END IF;

  GET DIAGNOSTICS v_updated = ROW_COUNT;

  PERFORM set_config('campy.review_owner_reply', '', true);

  IF v_updated = 0 THEN
    RAISE EXCEPTION 'set_campground_review_owner_reply review not found'
      USING ERRCODE = 'P0002';
  END IF;

  RETURN p_review_id;
END;
$$;

REVOKE ALL ON FUNCTION public.set_campground_review_owner_reply(uuid, text)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_campground_review_owner_reply(uuid, text)
  FROM anon;
GRANT EXECUTE ON FUNCTION public.set_campground_review_owner_reply(uuid, text)
  TO authenticated;

COMMENT ON FUNCTION public.set_campground_review_owner_reply(uuid, text) IS
  'Set or clear the one public owner_reply for a review (#103 L2.5). Park '
  'owner (campgrounds.owner_id) or admin/platform_admin. NULL/blank clears. '
  'Uses campy.review_owner_reply GUC. SECURITY DEFINER.';

-- ---------------------------------------------------------------------------
-- Public list RPC: include owner_reply columns (DROP — return type change)
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.list_public_campground_reviews(
  uuid, integer, timestamptz, uuid
);

CREATE FUNCTION public.list_public_campground_reviews(
  p_campground_id uuid,
  p_limit integer DEFAULT 50,
  p_after_created_at timestamptz DEFAULT NULL,
  p_after_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  campground_id uuid,
  rating smallint,
  body text,
  author_display_name text,
  created_at timestamptz,
  updated_at timestamptz,
  edited_at timestamptz,
  owner_reply text,
  owner_replied_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_limit integer;
BEGIN
  IF p_campground_id IS NULL THEN
    RAISE EXCEPTION 'p_campground_id is required'
      USING ERRCODE = '22023';
  END IF;

  IF (p_after_created_at IS NULL) IS DISTINCT FROM (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'p_after_created_at and p_after_id must both be null or both set'
      USING ERRCODE = '22023';
  END IF;

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 51 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 51 (page_size+1)'
      USING ERRCODE = '22023';
  END IF;
  v_limit := p_limit;

  RETURN QUERY
  SELECT
    r.id,
    r.campground_id,
    r.rating,
    r.body,
    r.author_display_name,
    r.created_at,
    r.updated_at,
    r.edited_at,
    r.owner_reply,
    r.owner_replied_at
  FROM public.campground_reviews AS r
  WHERE r.campground_id = p_campground_id
    AND r.hidden_at IS NULL
    AND r.booking_confirmed
    AND (
      p_after_created_at IS NULL
      OR (r.created_at, r.id) < (p_after_created_at, p_after_id)
    )
  ORDER BY r.created_at DESC, r.id DESC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.list_public_campground_reviews(
  uuid, integer, timestamptz, uuid
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_public_campground_reviews(
  uuid, integer, timestamptz, uuid
) TO anon;
GRANT EXECUTE ON FUNCTION public.list_public_campground_reviews(
  uuid, integer, timestamptz, uuid
) TO authenticated;

COMMENT ON FUNCTION public.list_public_campground_reviews(
  uuid, integer, timestamptz, uuid
) IS
  'Public campground reviews newest-first with optional keyset cursor '
  '(created_at, id). Includes owner_reply / owner_replied_at (#103 L2.5). '
  'Explicit hidden_at IS NULL AND booking_confirmed. SECURITY INVOKER. '
  'p_limit 1..51 (raises 22023 outside). Both after_* null or both set.';

COMMIT;

-- #103d role-at-hide: stamp owner vs elevated at hide time.
-- Additive after #119 tip (41908) + #122 list (42231). Extends canonical
-- set_campground_review_hidden without dropping hide_rate_limited / scoped
-- reopen / elevated dismiss. Leave #103 open.
-- Apply via MCP first; rename file to live schema_migrations stamp.

BEGIN;

ALTER TABLE public.campground_reviews
  ADD COLUMN IF NOT EXISTS hidden_by_role text;

ALTER TABLE public.campground_reviews
  DROP CONSTRAINT IF EXISTS campground_reviews_hidden_by_role_chk;

ALTER TABLE public.campground_reviews
  ADD CONSTRAINT campground_reviews_hidden_by_role_chk
  CHECK (
    hidden_by_role IS NULL
    OR hidden_by_role IN ('owner', 'elevated')
  );

ALTER TABLE public.campground_reviews
  DROP CONSTRAINT IF EXISTS campground_reviews_hidden_audit_chk;

ALTER TABLE public.campground_reviews
  ADD CONSTRAINT campground_reviews_hidden_audit_chk
  CHECK (
    (
      hidden_at IS NULL
      AND hidden_by IS NULL
      AND hidden_reason IS NULL
      AND hidden_by_role IS NULL
    )
    OR (
      hidden_at IS NOT NULL
      AND (
        hidden_by_role IS NULL
        OR hidden_by_role IN ('owner', 'elevated')
      )
    )
  );

COMMENT ON COLUMN public.campground_reviews.hidden_by_role IS
  'Role at hide time: owner (park owner path) or elevated (admin / '
  'platform_admin). Durable vs demotion/delete of hidden_by. Cleared on '
  'unhide. NULL when public, or legacy hides before #103d (#103/#115).';

COMMENT ON CONSTRAINT campground_reviews_hidden_audit_chk
  ON public.campground_reviews IS
  'Public when hidden_at/by/reason/by_role all NULL. When hidden, hidden_at '
  'required; hidden_by may become NULL if moderator profile hard-deleted; '
  'hidden_by_role may be NULL for pre-#103d rows.';

-- No client grants on hidden_by_role (DEFINER RPCs only), matching hidden_by.
REVOKE SELECT (hidden_by_role)
  ON TABLE public.campground_reviews FROM authenticated;
REVOKE SELECT (hidden_by_role)
  ON TABLE public.campground_reviews FROM anon;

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
  v_edited_at timestamptz;
  v_reason text;
  v_caller_elevated boolean;
  v_updated integer;
  v_recent_audits integer;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'set_campground_review_hidden requires live authenticated user'
      USING ERRCODE = '42501';
  END IF;

  IF p_hide IS NULL THEN
    RAISE EXCEPTION 'set_campground_review_hidden p_hide is required'
      USING ERRCODE = '22023';
  END IF;

  SELECT r.campground_id, r.hidden_at, r.hidden_by, r.edited_at
    INTO v_campground_id, v_hidden_at, v_hidden_by, v_edited_at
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

    -- Cap audit appends before mutating (same txn rolls back on raise).
    IF NOT v_caller_elevated THEN
      SELECT COUNT(*)::integer
        INTO v_recent_audits
      FROM public.campground_review_flags AS f
      WHERE f.review_id = p_review_id
        AND f.reporter_id = v_uid
        AND f.source = 'owner_hide_audit'
        AND f.created_at > (now() - interval '1 hour');

      IF v_recent_audits >= 5 THEN
        RAISE EXCEPTION 'set_campground_review_hidden owner hide rate limited'
          USING ERRCODE = 'U0006',
                DETAIL = 'hide_rate_limited';
      END IF;
    END IF;

    PERFORM set_config('campy.review_moderate', '1', true);

    UPDATE public.campground_reviews AS r
    SET
      hidden_at = now(),
      hidden_by = v_uid,
      hidden_reason = v_reason,
      hidden_by_role = CASE
        WHEN v_caller_elevated THEN 'elevated'
        ELSE 'owner'
      END,
      updated_at = now()
    WHERE r.id = p_review_id
      AND r.hidden_at IS NULL;

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated > 0 THEN
      UPDATE public.campground_review_flags AS f
      SET status = 'actioned'
      WHERE f.review_id = p_review_id
        AND f.status = 'open';

      -- Park owner hide: append a new audit row (do not upsert a prior report).
      IF NOT v_caller_elevated THEN
        INSERT INTO public.campground_review_flags (
          review_id,
          reporter_id,
          reason,
          status,
          is_owner_flag,
          source
        )
        VALUES (
          p_review_id,
          v_uid,
          v_reason,
          'open',
          true,
          'owner_hide_audit'
        );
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
      hidden_by_role = NULL,
      updated_at = now()
    WHERE r.id = p_review_id
      AND r.hidden_at IS NOT NULL;

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated > 0 THEN
      -- Dismiss owner-hide audit(s) for this cycle only.
      UPDATE public.campground_review_flags AS f
      SET status = 'dismissed'
      WHERE f.review_id = p_review_id
        AND f.status = 'open'
        AND f.source = 'owner_hide_audit';

      IF v_caller_elevated THEN
        -- Support admin judged the hide: dismiss actioned reports so a later
        -- owner hide→unhide cycle cannot reopen them onto the queue.
        UPDATE public.campground_review_flags AS f
        SET status = 'dismissed'
        WHERE f.review_id = p_review_id
          AND f.status = 'actioned'
          AND f.source = 'report';
      ELSE
        -- Owner unhide: drop the owner's own prior report (they just
        -- signaled the review is fine).
        UPDATE public.campground_review_flags AS f
        SET status = 'dismissed'
        WHERE f.review_id = p_review_id
          AND f.status = 'actioned'
          AND f.source = 'report'
          AND f.reporter_id = v_uid;

        -- Reopen other reporters' actioned reports filed after the last
        -- edit and at/before this hide (exclude stale pre-edit reports).
        UPDATE public.campground_review_flags AS f
        SET status = 'open'
        WHERE f.review_id = p_review_id
          AND f.status = 'actioned'
          AND f.source = 'report'
          AND f.reporter_id IS DISTINCT FROM v_uid
          AND f.created_at <= v_hidden_at
          AND (
            v_edited_at IS NULL
            OR (
              v_edited_at <= v_hidden_at
              AND f.created_at > v_edited_at
            )
          );
      END IF;
    END IF;

    PERFORM set_config('campy.review_moderate', '', true);
  END IF;

  RETURN p_review_id;
END;
$$;
COMMENT ON FUNCTION public.set_campground_review_hidden(uuid, boolean, text) IS
  'Hide/unhide for park owner / admin / platform_admin (#103/#115/L2.4/#117/#119). '
  'Hide requires a non-empty reason. Owner may only unhide own hides; support '
  'admin may unhide any. Hide marks open flags actioned (only this path sets '
  'actioned); non-elevated owner hide APPENDS owner_hide_audit (max 5 per '
  'review+owner per hour; DETAIL hide_rate_limited). Unhide dismisses open '
  'owner_hide_audit only. Owner unhide dismisses the callers own actioned '
  'source=report and reopens other actioned source=report filed after the '
  'last edit and at/before that hide. Support-admin unhide dismisses actioned '
  'source=report (prevents later owner reopen). Canonical hide RPC — #120 '
  'must not redefine.';


DROP FUNCTION IF EXISTS public.list_open_flagged_campground_reviews(integer);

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
  hidden_by_role text,
  flag_count integer,
  has_owner_flag boolean,
  latest_flag_at timestamptz,
  flags jsonb,
  context_flag_count integer,
  has_more boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := 50;
  v_context_cap integer := 20;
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
  WITH open_reviews AS (
    SELECT DISTINCT f.review_id
    FROM public.campground_review_flags AS f
    WHERE f.status = 'open'
  ),
  eligible AS (
    SELECT
      r.id AS review_id,
      r.campground_id,
      c.name AS campground_name,
      r.rating,
      r.body,
      r.author_display_name,
      r.created_at AS review_created_at,
      r.hidden_at,
      r.hidden_by_role,
      f.id AS flag_id,
      f.reason,
      f.is_owner_flag,
      f.created_at AS flag_created_at,
      f.status AS flag_status,
      f.source AS flag_source
    FROM open_reviews AS o
    INNER JOIN public.campground_reviews AS r ON r.id = o.review_id
    INNER JOIN public.campgrounds AS c ON c.id = r.campground_id
    INNER JOIN public.campground_review_flags AS f
      ON f.review_id = r.id
     AND (
       f.status = 'open'
       OR (
         f.status = 'actioned'
         AND f.source = 'report'
         AND r.hidden_at IS NOT NULL
         AND f.created_at <= r.hidden_at
         AND EXISTS (
           SELECT 1
           FROM public.campground_review_flags AS a
           WHERE a.review_id = r.id
             AND a.source = 'owner_hide_audit'
             AND a.status = 'open'
         )
       )
     )
  ),
  ranked AS (
    SELECT
      e.*,
      CASE
        WHEN e.flag_status = 'actioned' THEN
          row_number() OVER (
            PARTITION BY e.review_id, e.flag_status
            ORDER BY e.flag_created_at DESC, e.flag_id DESC
          )
        ELSE 0
      END AS actioned_rank,
      COUNT(*) FILTER (WHERE e.flag_status = 'actioned')
        OVER (PARTITION BY e.review_id) AS context_total
    FROM eligible AS e
  ),
  capped AS (
    SELECT *
    FROM ranked AS r
    WHERE r.flag_status = 'open'
       OR r.actioned_rank <= v_context_cap
  ),
  grouped AS (
    SELECT
      c.review_id,
      c.campground_id,
      c.campground_name,
      c.rating,
      c.body,
      c.author_display_name,
      c.review_created_at,
      c.hidden_at,
      c.hidden_by_role,
      COUNT(*) FILTER (WHERE c.flag_status = 'open')::integer AS flag_count,
      COALESCE(
        BOOL_OR(c.flag_status = 'open' AND c.is_owner_flag),
        false
      ) AS has_owner_flag,
      MAX(c.flag_created_at) FILTER (WHERE c.flag_status = 'open')
        AS latest_flag_at,
      COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'id', c.flag_id,
            'reason', c.reason,
            'isOwnerFlag', c.is_owner_flag,
            'createdAt', c.flag_created_at,
            'status', c.flag_status,
            'source', c.flag_source
          )
          ORDER BY
            (c.flag_status = 'open') DESC,
            c.is_owner_flag DESC,
            c.flag_created_at DESC
        ),
        '[]'::jsonb
      ) AS flags,
      COALESCE(MAX(c.context_total), 0)::integer AS context_flag_count
    FROM capped AS c
    GROUP BY
      c.review_id,
      c.campground_id,
      c.campground_name,
      c.rating,
      c.body,
      c.author_display_name,
      c.review_created_at,
      c.hidden_at,
      c.hidden_by_role
  ),
  counted AS (
    SELECT COUNT(*)::integer AS total FROM grouped
  )
  SELECT
    g.review_id,
    g.campground_id,
    g.campground_name,
    g.rating,
    g.body,
    g.author_display_name,
    g.review_created_at,
    g.hidden_at,
    g.hidden_by_role,
    g.flag_count,
    g.has_owner_flag,
    g.latest_flag_at,
    g.flags,
    g.context_flag_count,
    (c.total > v_limit) AS has_more
  FROM grouped AS g
  CROSS JOIN counted AS c
  ORDER BY g.has_owner_flag DESC, g.latest_flag_at DESC, g.review_id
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
  'Support admin queue: reviews with open flags, owner open flags first; '
  'hard-capped (default 50, max 100) with has_more. Returns hidden_by_role '
  '(owner|elevated|null) for role-at-hide (#103d). When a review is hidden '
  'and has an open owner_hide_audit, flags JSON also includes up to 20 newest '
  'actioned source=report rows with created_at <= hidden_at (context_flag_count '
  '= uncapped total). Rank is within actioned rows only. Stack on #119 tip. '
  'Additive after #122 list; does not drop hide_rate_limited / scoped unhide.';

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
    NEW.hidden_by_role := NULL;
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
     OR NEW.hidden_by_role IS DISTINCT FROM OLD.hidden_by_role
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
    NEW.hidden_by_role := OLD.hidden_by_role;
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
       AND NEW.hidden_by_role IS NOT DISTINCT FROM OLD.hidden_by_role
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
  'INSERT eligibility + UPDATE freeze. Hide cols (incl. hidden_by_role) via '
  'campy.review_moderate; owner_reply via campy.review_owner_reply. '
  'Park-owner-only reply; freeze owner_replied_by (#103/#115/#118/#103d).';

COMMIT;

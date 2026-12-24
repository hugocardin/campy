-- Issue 216: keyset "Load more" pagination for messaging inbox lists
-- and thread messages. Leave the issue open. Apply after merge.
-- Do not apply to shared/live Supabase from this PR.
-- Timestamp sits after 20261224070000_bookings_confirmation_locale_es.sql.

BEGIN;

-- Drop the unbounded slice-1 signatures so PostgREST has one function
-- per name. New arguments have defaults, so existing no-cursor callers
-- still resolve.
DROP FUNCTION IF EXISTS public.list_my_message_threads();
DROP FUNCTION IF EXISTS public.list_campground_message_threads(uuid);
DROP FUNCTION IF EXISTS public.list_message_thread_messages(uuid, timestamptz, uuid);

CREATE OR REPLACE FUNCTION public.list_my_message_threads(
  p_before_last_message_at timestamptz DEFAULT NULL,
  p_before_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 25
)
RETURNS TABLE (
  id uuid,
  campground_id uuid,
  campground_name text,
  booking_id uuid,
  last_message_at timestamptz,
  last_message_preview text,
  unread boolean,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_limit integer;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'messaging requires a live session'
      USING ERRCODE = '42501';
  END IF;

  -- Cursor id is required to page. Timestamp may be NULL when the last
  -- row of the previous page had no messages (NULLS LAST).
  IF p_before_id IS NULL AND p_before_last_message_at IS NOT NULL THEN
    RAISE EXCEPTION 'p_before_id is required when p_before_last_message_at is set'
      USING ERRCODE = '22023';
  END IF;

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 100'
      USING ERRCODE = '22023';
  END IF;
  v_limit := p_limit;

  -- Branch the keyset so the planner can seek
  -- message_threads_guest_last_idx instead of filtering a generic OR.
  IF p_before_id IS NULL THEN
    RETURN QUERY
    SELECT
      t.id,
      t.campground_id,
      c.name,
      t.booking_id,
      t.last_message_at,
      t.last_message_preview,
      (
        t.last_message_at IS NOT NULL
        AND t.last_sender_user_id IS DISTINCT FROM t.guest_user_id
        AND (t.guest_last_read_at IS NULL OR t.last_message_at > t.guest_last_read_at)
      ) AS unread,
      t.created_at
    FROM public.message_threads AS t
    INNER JOIN public.campgrounds AS c ON c.id = t.campground_id
    WHERE t.guest_user_id = v_uid
    ORDER BY t.last_message_at DESC NULLS LAST, t.id DESC
    LIMIT v_limit;
    RETURN;
  END IF;

  IF p_before_last_message_at IS NULL THEN
    RETURN QUERY
    SELECT
      t.id,
      t.campground_id,
      c.name,
      t.booking_id,
      t.last_message_at,
      t.last_message_preview,
      (
        t.last_message_at IS NOT NULL
        AND t.last_sender_user_id IS DISTINCT FROM t.guest_user_id
        AND (t.guest_last_read_at IS NULL OR t.last_message_at > t.guest_last_read_at)
      ) AS unread,
      t.created_at
    FROM public.message_threads AS t
    INNER JOIN public.campgrounds AS c ON c.id = t.campground_id
    WHERE t.guest_user_id = v_uid
      AND t.last_message_at IS NULL
      AND t.id < p_before_id
    ORDER BY t.last_message_at DESC NULLS LAST, t.id DESC
    LIMIT v_limit;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    t.id,
    t.campground_id,
    c.name,
    t.booking_id,
    t.last_message_at,
    t.last_message_preview,
    (
      t.last_message_at IS NOT NULL
      AND t.last_sender_user_id IS DISTINCT FROM t.guest_user_id
      AND (t.guest_last_read_at IS NULL OR t.last_message_at > t.guest_last_read_at)
    ) AS unread,
    t.created_at
  FROM public.message_threads AS t
  INNER JOIN public.campgrounds AS c ON c.id = t.campground_id
  WHERE t.guest_user_id = v_uid
    AND (
      t.last_message_at < p_before_last_message_at
      OR t.last_message_at IS NULL
      OR (
        t.last_message_at = p_before_last_message_at
        AND t.id < p_before_id
      )
    )
  ORDER BY t.last_message_at DESC NULLS LAST, t.id DESC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.list_my_message_threads(timestamptz, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_my_message_threads(timestamptz, uuid, integer) FROM anon;
GRANT EXECUTE ON FUNCTION public.list_my_message_threads(timestamptz, uuid, integer) TO authenticated;

COMMENT ON FUNCTION public.list_my_message_threads(timestamptz, uuid, integer) IS
  'Guest inbox page, newest activity first (#216). Default 25 rows. Optional keyset (p_before_last_message_at, p_before_id). p_limit 1..100.';

CREATE OR REPLACE FUNCTION public.list_campground_message_threads(
  p_campground_id uuid,
  p_before_last_message_at timestamptz DEFAULT NULL,
  p_before_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 25
)
RETURNS TABLE (
  id uuid,
  campground_id uuid,
  guest_user_id uuid,
  guest_full_name text,
  guest_deleted boolean,
  booking_id uuid,
  last_message_at timestamptz,
  last_message_preview text,
  unread boolean,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer;
BEGIN
  IF p_campground_id IS NULL OR NOT public.can_manage_campground(p_campground_id) THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.campgrounds AS c WHERE c.id = p_campground_id
  ) THEN
    RAISE EXCEPTION 'campground not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_before_id IS NULL AND p_before_last_message_at IS NOT NULL THEN
    RAISE EXCEPTION 'p_before_id is required when p_before_last_message_at is set'
      USING ERRCODE = '22023';
  END IF;

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 100'
      USING ERRCODE = '22023';
  END IF;
  v_limit := p_limit;

  -- Branch the keyset so the planner can seek
  -- message_threads_park_last_idx instead of filtering a generic OR.
  IF p_before_id IS NULL THEN
    RETURN QUERY
    SELECT
      t.id,
      t.campground_id,
      t.guest_user_id,
      CASE
        WHEN p.deleted_at IS NOT NULL THEN NULL
        ELSE NULLIF(btrim(p.full_name), '')
      END,
      (p.deleted_at IS NOT NULL),
      t.booking_id,
      t.last_message_at,
      t.last_message_preview,
      (
        t.last_message_at IS NOT NULL
        AND t.last_sender_user_id IS NOT DISTINCT FROM t.guest_user_id
        AND (t.park_last_read_at IS NULL OR t.last_message_at > t.park_last_read_at)
      ) AS unread,
      t.created_at
    FROM public.message_threads AS t
    LEFT JOIN public.profiles AS p ON p.id = t.guest_user_id
    WHERE t.campground_id = p_campground_id
    ORDER BY t.last_message_at DESC NULLS LAST, t.id DESC
    LIMIT v_limit;
    RETURN;
  END IF;

  IF p_before_last_message_at IS NULL THEN
    RETURN QUERY
    SELECT
      t.id,
      t.campground_id,
      t.guest_user_id,
      CASE
        WHEN p.deleted_at IS NOT NULL THEN NULL
        ELSE NULLIF(btrim(p.full_name), '')
      END,
      (p.deleted_at IS NOT NULL),
      t.booking_id,
      t.last_message_at,
      t.last_message_preview,
      (
        t.last_message_at IS NOT NULL
        AND t.last_sender_user_id IS NOT DISTINCT FROM t.guest_user_id
        AND (t.park_last_read_at IS NULL OR t.last_message_at > t.park_last_read_at)
      ) AS unread,
      t.created_at
    FROM public.message_threads AS t
    LEFT JOIN public.profiles AS p ON p.id = t.guest_user_id
    WHERE t.campground_id = p_campground_id
      AND t.last_message_at IS NULL
      AND t.id < p_before_id
    ORDER BY t.last_message_at DESC NULLS LAST, t.id DESC
    LIMIT v_limit;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    t.id,
    t.campground_id,
    t.guest_user_id,
    CASE
      WHEN p.deleted_at IS NOT NULL THEN NULL
      ELSE NULLIF(btrim(p.full_name), '')
    END,
    (p.deleted_at IS NOT NULL),
    t.booking_id,
    t.last_message_at,
    t.last_message_preview,
    (
      t.last_message_at IS NOT NULL
      AND t.last_sender_user_id IS NOT DISTINCT FROM t.guest_user_id
      AND (t.park_last_read_at IS NULL OR t.last_message_at > t.park_last_read_at)
    ) AS unread,
    t.created_at
  FROM public.message_threads AS t
  LEFT JOIN public.profiles AS p ON p.id = t.guest_user_id
  WHERE t.campground_id = p_campground_id
    AND (
      t.last_message_at < p_before_last_message_at
      OR t.last_message_at IS NULL
      OR (
        t.last_message_at = p_before_last_message_at
        AND t.id < p_before_id
      )
    )
  ORDER BY t.last_message_at DESC NULLS LAST, t.id DESC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.list_campground_message_threads(uuid, timestamptz, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_campground_message_threads(uuid, timestamptz, uuid, integer) FROM anon;
GRANT EXECUTE ON FUNCTION public.list_campground_message_threads(uuid, timestamptz, uuid, integer)
  TO authenticated;

COMMENT ON FUNCTION public.list_campground_message_threads(uuid, timestamptz, uuid, integer) IS
  'Park-ops inbox page for one campground (#216). Default 25 rows. Optional keyset (p_before_last_message_at, p_before_id). p_limit 1..100. Requires can_manage_campground.';

CREATE OR REPLACE FUNCTION public.list_message_thread_messages(
  p_thread_id uuid,
  p_after_created_at timestamptz DEFAULT NULL,
  p_after_id uuid DEFAULT NULL,
  p_before_created_at timestamptz DEFAULT NULL,
  p_before_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  id uuid,
  thread_id uuid,
  sender_user_id uuid,
  sender_is_guest boolean,
  body text,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_guest uuid;
  v_limit integer;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'messaging requires a live session'
      USING ERRCODE = '42501';
  END IF;

  IF NOT public.can_access_message_thread(p_thread_id) THEN
    RAISE EXCEPTION 'thread not accessible'
      USING ERRCODE = '42501';
  END IF;

  IF (p_after_created_at IS NULL) IS DISTINCT FROM (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'p_after_created_at and p_after_id must both be null or both set'
      USING ERRCODE = '22023';
  END IF;

  IF (p_before_created_at IS NULL) IS DISTINCT FROM (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'p_before_created_at and p_before_id must both be null or both set'
      USING ERRCODE = '22023';
  END IF;

  IF p_after_created_at IS NOT NULL AND p_before_created_at IS NOT NULL THEN
    RAISE EXCEPTION 'forward and backward message cursors cannot be combined'
      USING ERRCODE = '22023';
  END IF;

  SELECT t.guest_user_id INTO v_guest
  FROM public.message_threads AS t
  WHERE t.id = p_thread_id;

  -- Forward polling keeps the slice-1 after-cursor and stays unbounded so
  -- a burst of new messages is not truncated by the backward page size.
  IF p_after_created_at IS NOT NULL THEN
    RETURN QUERY
    SELECT
      m.id,
      m.thread_id,
      m.sender_user_id,
      (m.sender_user_id = v_guest),
      m.body,
      m.created_at
    FROM public.messages AS m
    WHERE m.thread_id = p_thread_id
      AND (m.created_at, m.id) > (p_after_created_at, p_after_id)
    ORDER BY m.created_at, m.id;
    RETURN;
  END IF;

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 100'
      USING ERRCODE = '22023';
  END IF;
  v_limit := p_limit;

  -- Latest page (no before cursor) or older page: take newest matching
  -- rows, then return them oldest-first so the thread view can render
  -- and prepend without reversing on the client. Row-value comparison
  -- keeps the boundary in the messages_thread_created_idx seek.
  IF p_before_created_at IS NULL THEN
    RETURN QUERY
    SELECT
      page.id,
      page.thread_id,
      page.sender_user_id,
      page.sender_is_guest,
      page.body,
      page.created_at
    FROM (
      SELECT
        m.id,
        m.thread_id,
        m.sender_user_id,
        (m.sender_user_id = v_guest) AS sender_is_guest,
        m.body,
        m.created_at
      FROM public.messages AS m
      WHERE m.thread_id = p_thread_id
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT v_limit
    ) AS page
    ORDER BY page.created_at, page.id;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    page.id,
    page.thread_id,
    page.sender_user_id,
    page.sender_is_guest,
    page.body,
    page.created_at
  FROM (
    SELECT
      m.id,
      m.thread_id,
      m.sender_user_id,
      (m.sender_user_id = v_guest) AS sender_is_guest,
      m.body,
      m.created_at
    FROM public.messages AS m
    WHERE m.thread_id = p_thread_id
      AND (m.created_at, m.id) < (p_before_created_at, p_before_id)
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT v_limit
  ) AS page
  ORDER BY page.created_at, page.id;
END;
$$;

REVOKE ALL ON FUNCTION public.list_message_thread_messages(uuid, timestamptz, uuid, timestamptz, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_message_thread_messages(uuid, timestamptz, uuid, timestamptz, uuid, integer) FROM anon;
GRANT EXECUTE ON FUNCTION public.list_message_thread_messages(uuid, timestamptz, uuid, timestamptz, uuid, integer)
  TO authenticated;

COMMENT ON FUNCTION public.list_message_thread_messages(uuid, timestamptz, uuid, timestamptz, uuid, integer) IS
  'Thread messages (#216). Latest 50 by default; older pages via (p_before_created_at, p_before_id). Forward poll via (p_after_created_at, p_after_id) stays unbounded. p_limit 1..100 on backward/latest pages. Returns chronological order.';

COMMIT;

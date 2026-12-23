-- #191 slice 1: guest ↔ park message threads (optional booking link).
-- RLS: thread guest, that park's owner / campground admins (can_manage),
-- and no one else. Writes go through SECURITY DEFINER RPCs.
-- Idempotent. Do not apply to shared/live Supabase from this PR —
-- apply after merge.

BEGIN;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.message_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campground_id uuid NOT NULL REFERENCES public.campgrounds (id) ON DELETE RESTRICT,
  guest_user_id uuid NOT NULL REFERENCES public.profiles (id) ON DELETE RESTRICT,
  booking_id uuid REFERENCES public.bookings (id) ON DELETE RESTRICT,
  last_message_at timestamptz,
  last_sender_user_id uuid REFERENCES public.profiles (id) ON DELETE SET NULL,
  last_message_preview text,
  guest_last_read_at timestamptz,
  park_last_read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT message_threads_preview_len CHECK (
    last_message_preview IS NULL
    OR char_length(last_message_preview) BETWEEN 1 AND 140
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS message_threads_guest_park_unlinked_uidx
  ON public.message_threads (guest_user_id, campground_id)
  WHERE booking_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS message_threads_booking_uidx
  ON public.message_threads (booking_id)
  WHERE booking_id IS NOT NULL;

-- Bookings are not hard-deleted in normal operation. RESTRICT avoids
-- ON DELETE SET NULL colliding with the unlinked-thread unique index.
ALTER TABLE public.message_threads
  DROP CONSTRAINT IF EXISTS message_threads_booking_id_fkey;
ALTER TABLE public.message_threads
  ADD CONSTRAINT message_threads_booking_id_fkey
  FOREIGN KEY (booking_id) REFERENCES public.bookings (id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS message_threads_guest_last_idx
  ON public.message_threads (guest_user_id, last_message_at DESC NULLS LAST, id DESC);

CREATE INDEX IF NOT EXISTS message_threads_park_last_idx
  ON public.message_threads (campground_id, last_message_at DESC NULLS LAST, id DESC);

CREATE TABLE IF NOT EXISTS public.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL REFERENCES public.message_threads (id) ON DELETE CASCADE,
  sender_user_id uuid NOT NULL REFERENCES public.profiles (id) ON DELETE RESTRICT,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT messages_body_len CHECK (
    char_length(btrim(body)) BETWEEN 1 AND 4000
  )
);

CREATE INDEX IF NOT EXISTS messages_thread_created_idx
  ON public.messages (thread_id, created_at, id);

COMMENT ON TABLE public.message_threads IS
  'Guest ↔ campground message threads (#191). Optional booking_id when started from a booking. '
  'One unlinked thread per guest+park; one thread per booking. RLS: guest or can_manage_campground.';

COMMENT ON TABLE public.messages IS
  'Messages in a guest ↔ park thread (#191). Immutable after insert. RLS follows the parent thread.';

COMMENT ON COLUMN public.message_threads.booking_id IS
  'Set when the guest starts the thread from a booking; NULL for a park-detail thread.';

-- ---------------------------------------------------------------------------
-- Access helper
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_access_message_thread(p_thread_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    p_thread_id IS NOT NULL
    AND (SELECT auth.uid()) IS NOT NULL
    AND public._campy_caller_is_live()
    AND EXISTS (
      SELECT 1
      FROM public.message_threads AS t
      WHERE t.id = p_thread_id
        AND (
          t.guest_user_id = (SELECT auth.uid())
          OR public.can_manage_campground(t.campground_id)
        )
    );
$$;

REVOKE ALL ON FUNCTION public.can_access_message_thread(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.can_access_message_thread(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.can_access_message_thread(uuid) TO authenticated;

COMMENT ON FUNCTION public.can_access_message_thread(uuid) IS
  'True when the live caller is the thread guest or can manage the thread park (#191).';

-- ---------------------------------------------------------------------------
-- RLS + grants (SELECT only; writes via RPC)
-- ---------------------------------------------------------------------------
ALTER TABLE public.message_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS message_threads_select_participant ON public.message_threads;
CREATE POLICY message_threads_select_participant ON public.message_threads
  FOR SELECT TO authenticated
  USING (
    (SELECT public._campy_caller_is_live())
    AND (
      guest_user_id = (SELECT auth.uid())
      OR (SELECT public.can_manage_campground(campground_id))
    )
  );

DROP POLICY IF EXISTS messages_select_participant ON public.messages;
CREATE POLICY messages_select_participant ON public.messages
  FOR SELECT TO authenticated
  USING ((SELECT public.can_access_message_thread(thread_id)));

REVOKE ALL ON TABLE public.message_threads FROM PUBLIC;
REVOKE ALL ON TABLE public.message_threads FROM anon;
REVOKE ALL ON TABLE public.message_threads FROM authenticated;
GRANT SELECT ON TABLE public.message_threads TO authenticated;

REVOKE ALL ON TABLE public.messages FROM PUBLIC;
REVOKE ALL ON TABLE public.messages FROM anon;
REVOKE ALL ON TABLE public.messages FROM authenticated;
GRANT SELECT ON TABLE public.messages TO authenticated;

-- ---------------------------------------------------------------------------
-- Body normalize
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._campy_normalize_message_body(p_body text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_body text;
BEGIN
  v_body := btrim(COALESCE(p_body, ''));
  IF v_body = '' THEN
    RAISE EXCEPTION 'message body required'
      USING ERRCODE = '22023', DETAIL = 'message_body_required';
  END IF;
  IF char_length(v_body) > 4000 THEN
    RAISE EXCEPTION 'message body too long'
      USING ERRCODE = '22001', DETAIL = 'message_body_too_long';
  END IF;
  RETURN v_body;
END;
$$;

REVOKE ALL ON FUNCTION public._campy_normalize_message_body(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_normalize_message_body(text) FROM anon;
REVOKE ALL ON FUNCTION public._campy_normalize_message_body(text) FROM authenticated;

-- ---------------------------------------------------------------------------
-- After insert: bump thread preview / last sender
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._campy_message_after_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_preview text;
BEGIN
  v_preview := left(NEW.body, 140);
  -- Advance preview only. A slower insert with an earlier created_at must not
  -- roll last_message_* or read receipts backwards.
  UPDATE public.message_threads AS t
  SET
    last_message_at = NEW.created_at,
    last_sender_user_id = NEW.sender_user_id,
    last_message_preview = v_preview,
    updated_at = GREATEST(t.updated_at, NEW.created_at),
    guest_last_read_at = CASE
      WHEN NEW.sender_user_id = t.guest_user_id THEN GREATEST(
        COALESCE(t.guest_last_read_at, '-infinity'::timestamptz),
        NEW.created_at
      )
      ELSE t.guest_last_read_at
    END,
    park_last_read_at = CASE
      WHEN NEW.sender_user_id IS DISTINCT FROM t.guest_user_id THEN GREATEST(
        COALESCE(t.park_last_read_at, '-infinity'::timestamptz),
        NEW.created_at
      )
      ELSE t.park_last_read_at
    END
  WHERE t.id = NEW.thread_id
    AND (
      t.last_message_at IS NULL
      OR NEW.created_at >= t.last_message_at
    );
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public._campy_message_after_insert() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_messages_after_insert ON public.messages;
CREATE TRIGGER trg_messages_after_insert
  AFTER INSERT ON public.messages
  FOR EACH ROW
  EXECUTE FUNCTION public._campy_message_after_insert();

-- ---------------------------------------------------------------------------
-- start_message_thread
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.start_message_thread(
  p_campground_id uuid,
  p_booking_id uuid,
  p_body text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_body text;
  v_thread uuid;
  v_park_active boolean;
  v_booking_user uuid;
  v_booking_park uuid;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'messaging requires a live session'
      USING ERRCODE = '42501';
  END IF;

  IF p_campground_id IS NULL THEN
    RAISE EXCEPTION 'campground required'
      USING ERRCODE = '22023', DETAIL = 'campground_required';
  END IF;

  IF public.can_manage_campground(p_campground_id) THEN
    RAISE EXCEPTION 'park managers reply from park ops'
      USING ERRCODE = '42501', DETAIL = 'park_manager_cannot_start';
  END IF;

  SELECT c.active INTO v_park_active
  FROM public.campgrounds AS c
  WHERE c.id = p_campground_id;

  IF v_park_active IS NULL THEN
    RAISE EXCEPTION 'campground not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_booking_id IS NOT NULL THEN
    SELECT b.user_id, s.campground_id
      INTO v_booking_user, v_booking_park
    FROM public.bookings AS b
    INNER JOIN public.sites AS s ON s.id = b.site_id
    WHERE b.id = p_booking_id;

    IF v_booking_user IS NULL THEN
      RAISE EXCEPTION 'booking not found'
        USING ERRCODE = 'P0002';
    END IF;
    IF v_booking_user IS DISTINCT FROM v_uid THEN
      RAISE EXCEPTION 'booking does not belong to caller'
        USING ERRCODE = '42501';
    END IF;
    IF v_booking_park IS DISTINCT FROM p_campground_id THEN
      RAISE EXCEPTION 'booking is not for this campground'
        USING ERRCODE = '22023', DETAIL = 'booking_park_mismatch';
    END IF;
  ELSIF v_park_active IS NOT TRUE THEN
    RAISE EXCEPTION 'campground is not active'
      USING ERRCODE = 'P0002';
  END IF;

  v_body := public._campy_normalize_message_body(p_body);

  IF p_booking_id IS NULL THEN
    INSERT INTO public.message_threads (campground_id, guest_user_id, booking_id)
    VALUES (p_campground_id, v_uid, NULL)
    ON CONFLICT (guest_user_id, campground_id) WHERE booking_id IS NULL
    DO NOTHING
    RETURNING id INTO v_thread;

    IF v_thread IS NULL THEN
      SELECT t.id INTO v_thread
      FROM public.message_threads AS t
      WHERE t.guest_user_id = v_uid
        AND t.campground_id = p_campground_id
        AND t.booking_id IS NULL;
    END IF;
  ELSE
    INSERT INTO public.message_threads (campground_id, guest_user_id, booking_id)
    VALUES (p_campground_id, v_uid, p_booking_id)
    ON CONFLICT (booking_id) WHERE booking_id IS NOT NULL
    DO NOTHING
    RETURNING id INTO v_thread;

    IF v_thread IS NULL THEN
      SELECT t.id INTO v_thread
      FROM public.message_threads AS t
      WHERE t.booking_id = p_booking_id;
    END IF;
  END IF;

  IF v_thread IS NULL THEN
    RAISE EXCEPTION 'could not open message thread'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1
  FROM public.message_threads
  WHERE id = v_thread
  FOR UPDATE;

  INSERT INTO public.messages (thread_id, sender_user_id, body)
  VALUES (v_thread, v_uid, v_body);

  RETURN v_thread;
END;
$$;

REVOKE ALL ON FUNCTION public.start_message_thread(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.start_message_thread(uuid, uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.start_message_thread(uuid, uuid, text) TO authenticated;

COMMENT ON FUNCTION public.start_message_thread(uuid, uuid, text) IS
  'Guest starts or continues a park thread (#191). Optional booking_id must belong to the caller.';

-- ---------------------------------------------------------------------------
-- post_message
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.post_message(
  p_thread_id uuid,
  p_body text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_body text;
  v_message uuid;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'messaging requires a live session'
      USING ERRCODE = '42501';
  END IF;

  IF NOT public.can_access_message_thread(p_thread_id) THEN
    RAISE EXCEPTION 'thread not accessible'
      USING ERRCODE = '42501';
  END IF;

  v_body := public._campy_normalize_message_body(p_body);

  PERFORM 1
  FROM public.message_threads
  WHERE id = p_thread_id
  FOR UPDATE;

  INSERT INTO public.messages (thread_id, sender_user_id, body)
  VALUES (p_thread_id, v_uid, v_body)
  RETURNING id INTO v_message;

  RETURN v_message;
END;
$$;

REVOKE ALL ON FUNCTION public.post_message(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.post_message(uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.post_message(uuid, text) TO authenticated;

COMMENT ON FUNCTION public.post_message(uuid, text) IS
  'Post a reply on an accessible guest ↔ park thread (#191).';

-- ---------------------------------------------------------------------------
-- mark_message_thread_read
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.mark_message_thread_read(uuid);

CREATE OR REPLACE FUNCTION public.mark_message_thread_read(
  p_thread_id uuid,
  p_read_up_to timestamptz DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_guest uuid;
  v_park uuid;
  v_last timestamptz;
  v_up_to timestamptz;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'messaging requires a live session'
      USING ERRCODE = '42501';
  END IF;

  SELECT t.guest_user_id, t.campground_id, t.last_message_at
    INTO v_guest, v_park, v_last
  FROM public.message_threads AS t
  WHERE t.id = p_thread_id;

  IF v_guest IS NULL THEN
    RAISE EXCEPTION 'thread not found'
      USING ERRCODE = 'P0002';
  END IF;

  -- Cap at messages the viewer actually rendered. A later arrival stays unread.
  v_up_to := LEAST(
    COALESCE(p_read_up_to, v_last, clock_timestamp()),
    COALESCE(v_last, clock_timestamp()),
    clock_timestamp()
  );

  IF v_guest = v_uid THEN
    UPDATE public.message_threads
    SET guest_last_read_at = GREATEST(
          COALESCE(guest_last_read_at, '-infinity'::timestamptz),
          v_up_to
        ),
        updated_at = clock_timestamp()
    WHERE id = p_thread_id;
    RETURN;
  END IF;

  IF public.can_manage_campground(v_park) THEN
    UPDATE public.message_threads
    SET park_last_read_at = GREATEST(
          COALESCE(park_last_read_at, '-infinity'::timestamptz),
          v_up_to
        ),
        updated_at = clock_timestamp()
    WHERE id = p_thread_id;
    RETURN;
  END IF;

  RAISE EXCEPTION 'thread not accessible'
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public.mark_message_thread_read(uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.mark_message_thread_read(uuid, timestamptz) FROM anon;
GRANT EXECUTE ON FUNCTION public.mark_message_thread_read(uuid, timestamptz) TO authenticated;

COMMENT ON FUNCTION public.mark_message_thread_read(uuid, timestamptz) IS
  'Mark a thread read for the guest or the park side, up to a rendered message (#191).';

-- ---------------------------------------------------------------------------
-- Listing RPCs (display names; profiles stay own-row SELECT)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_my_message_threads()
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
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'messaging requires a live session'
      USING ERRCODE = '42501';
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
  ORDER BY t.last_message_at DESC NULLS LAST, t.id DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_my_message_threads() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_my_message_threads() FROM anon;
GRANT EXECUTE ON FUNCTION public.list_my_message_threads() TO authenticated;

COMMENT ON FUNCTION public.list_my_message_threads() IS
  'Guest inbox: own threads with park name and unread flag (#191).';

-- Guest site/park SELECT hides inactive parks, so a booking embed can lose
-- campground_id. This returns only the caller's booking → park link so
-- /profile/bookings can open booking-linked compose after deactivation.
CREATE OR REPLACE FUNCTION public.list_my_booking_parks()
RETURNS TABLE (
  booking_id uuid,
  campground_id uuid,
  campground_name text,
  currency text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'messaging requires a live session'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    b.id,
    s.campground_id,
    c.name,
    c.currency
  FROM public.bookings AS b
  INNER JOIN public.sites AS s ON s.id = b.site_id
  INNER JOIN public.campgrounds AS c ON c.id = s.campground_id
  WHERE b.user_id = v_uid;
END;
$$;

REVOKE ALL ON FUNCTION public.list_my_booking_parks() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_my_booking_parks() FROM anon;
GRANT EXECUTE ON FUNCTION public.list_my_booking_parks() TO authenticated;

COMMENT ON FUNCTION public.list_my_booking_parks() IS
  'Caller booking park ids and names, including inactive parks (#191).';

CREATE OR REPLACE FUNCTION public.list_campground_message_threads(
  p_campground_id uuid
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
  ORDER BY t.last_message_at DESC NULLS LAST, t.id DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_campground_message_threads(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_campground_message_threads(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.list_campground_message_threads(uuid)
  TO authenticated;

COMMENT ON FUNCTION public.list_campground_message_threads(uuid) IS
  'Park-ops inbox for one campground (#191). Requires can_manage_campground. Guest name omitted when soft-deleted.';

CREATE OR REPLACE FUNCTION public.get_message_thread(p_thread_id uuid)
RETURNS TABLE (
  id uuid,
  campground_id uuid,
  campground_name text,
  guest_user_id uuid,
  guest_full_name text,
  guest_deleted boolean,
  booking_id uuid,
  viewer_is_guest boolean,
  last_message_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'messaging requires a live session'
      USING ERRCODE = '42501';
  END IF;

  IF NOT public.can_access_message_thread(p_thread_id) THEN
    RAISE EXCEPTION 'thread not accessible'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    t.id,
    t.campground_id,
    c.name,
    t.guest_user_id,
    CASE
      WHEN p.deleted_at IS NOT NULL THEN NULL
      ELSE NULLIF(btrim(p.full_name), '')
    END,
    (p.deleted_at IS NOT NULL),
    t.booking_id,
    (t.guest_user_id = v_uid),
    t.last_message_at,
    t.created_at
  FROM public.message_threads AS t
  INNER JOIN public.campgrounds AS c ON c.id = t.campground_id
  LEFT JOIN public.profiles AS p ON p.id = t.guest_user_id
  WHERE t.id = p_thread_id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_message_thread(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_message_thread(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_message_thread(uuid) TO authenticated;

COMMENT ON FUNCTION public.get_message_thread(uuid) IS
  'Thread header for a participant (#191).';

CREATE OR REPLACE FUNCTION public.list_message_thread_messages(
  p_thread_id uuid,
  p_after_created_at timestamptz DEFAULT NULL,
  p_after_id uuid DEFAULT NULL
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
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'messaging requires a live session'
      USING ERRCODE = '42501';
  END IF;

  IF NOT public.can_access_message_thread(p_thread_id) THEN
    RAISE EXCEPTION 'thread not accessible'
      USING ERRCODE = '42501';
  END IF;

  SELECT t.guest_user_id INTO v_guest
  FROM public.message_threads AS t
  WHERE t.id = p_thread_id;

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
    AND (
      p_after_created_at IS NULL
      OR m.created_at > p_after_created_at
      OR (m.created_at = p_after_created_at AND p_after_id IS NOT NULL AND m.id > p_after_id)
    )
  ORDER BY m.created_at, m.id;
END;
$$;

REVOKE ALL ON FUNCTION public.list_message_thread_messages(uuid, timestamptz, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_message_thread_messages(uuid, timestamptz, uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.list_message_thread_messages(uuid, timestamptz, uuid)
  TO authenticated;

COMMENT ON FUNCTION public.list_message_thread_messages(uuid, timestamptz, uuid) IS
  'Messages for an accessible thread, optionally after a keyset cursor (#191).';

CREATE OR REPLACE FUNCTION public.count_unread_my_message_threads()
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_n integer;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RETURN 0;
  END IF;

  SELECT count(*)::integer INTO v_n
  FROM public.message_threads AS t
  WHERE t.guest_user_id = v_uid
    AND t.last_message_at IS NOT NULL
    AND t.last_sender_user_id IS DISTINCT FROM t.guest_user_id
    AND (t.guest_last_read_at IS NULL OR t.last_message_at > t.guest_last_read_at);

  RETURN COALESCE(v_n, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.count_unread_my_message_threads() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.count_unread_my_message_threads() FROM anon;
GRANT EXECUTE ON FUNCTION public.count_unread_my_message_threads() TO authenticated;

CREATE OR REPLACE FUNCTION public.count_unread_campground_message_threads(
  p_campground_id uuid
)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_n integer;
BEGIN
  IF p_campground_id IS NULL OR NOT public.can_manage_campground(p_campground_id) THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  SELECT count(*)::integer INTO v_n
  FROM public.message_threads AS t
  WHERE t.campground_id = p_campground_id
    AND t.last_message_at IS NOT NULL
    AND t.last_sender_user_id IS NOT DISTINCT FROM t.guest_user_id
    AND (t.park_last_read_at IS NULL OR t.last_message_at > t.park_last_read_at);

  RETURN COALESCE(v_n, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.count_unread_campground_message_threads(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.count_unread_campground_message_threads(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.count_unread_campground_message_threads(uuid)
  TO authenticated;

COMMIT;

-- Issue 235: in-app notifications, per-event channel preferences, and
-- platform-admin event settings. Leave issue 235 open.
-- Apply after merge. Do not apply to shared/live Supabase from this PR.
-- Latest main migration is 20261224201000_owner_plans_pay_at_park_rpcs.sql.

BEGIN;

-- ---------------------------------------------------------------------------
-- Event settings (code registry is the source of keys; this table overrides)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.notification_event_types (
  event_key text PRIMARY KEY,
  roles text[] NOT NULL,
  critical boolean NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  default_in_app boolean NOT NULL DEFAULT true,
  default_email boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by uuid REFERENCES public.profiles (id) ON DELETE SET NULL,
  CONSTRAINT notification_event_types_key_format CHECK (
    event_key ~ '^[a-z][a-z0-9_]{1,62}$'
  ),
  CONSTRAINT notification_event_types_roles_nonempty CHECK (
    cardinality(roles) > 0
  )
);

COMMENT ON TABLE public.notification_event_types IS
  'Platform overrides for notification event types (#235). '
  'Keys are created only by migrations. Platform admins may change '
  'critical, enabled, and default in-app / email. Non-admins cannot read or write.';

INSERT INTO public.notification_event_types (
  event_key, roles, critical, enabled, default_in_app, default_email
) VALUES
  (
    'park_cancelled_booking',
    ARRAY['user', 'owner', 'admin', 'platform_admin'],
    true, true, true, true
  ),
  (
    'booking_moved_site',
    ARRAY['user', 'owner', 'admin', 'platform_admin'],
    true, true, true, true
  ),
  (
    'new_message',
    ARRAY['user', 'owner', 'admin', 'platform_admin'],
    false, true, true, true
  ),
  (
    'new_booking',
    ARRAY['owner', 'admin', 'platform_admin'],
    false, true, true, true
  ),
  (
    'guest_cancelled_booking',
    ARRAY['owner', 'admin', 'platform_admin'],
    false, true, true, true
  )
ON CONFLICT (event_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.notification_event_type_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_key text NOT NULL,
  actor_id uuid REFERENCES public.profiles (id) ON DELETE SET NULL,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  old_critical boolean,
  new_critical boolean,
  old_enabled boolean,
  new_enabled boolean,
  old_default_in_app boolean,
  new_default_in_app boolean,
  old_default_email boolean,
  new_default_email boolean
);

COMMENT ON TABLE public.notification_event_type_audit IS
  'Append-only audit of platform-admin notification event setting changes (#235).';

CREATE INDEX IF NOT EXISTS notification_event_type_audit_changed_idx
  ON public.notification_event_type_audit (changed_at DESC, id DESC);

CREATE OR REPLACE FUNCTION public.audit_notification_event_type_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (
    OLD.critical IS DISTINCT FROM NEW.critical
    OR OLD.enabled IS DISTINCT FROM NEW.enabled
    OR OLD.default_in_app IS DISTINCT FROM NEW.default_in_app
    OR OLD.default_email IS DISTINCT FROM NEW.default_email
  ) THEN
    INSERT INTO public.notification_event_type_audit (
      event_key,
      actor_id,
      old_critical,
      new_critical,
      old_enabled,
      new_enabled,
      old_default_in_app,
      new_default_in_app,
      old_default_email,
      new_default_email
    ) VALUES (
      NEW.event_key,
      (SELECT auth.uid()),
      OLD.critical,
      NEW.critical,
      OLD.enabled,
      NEW.enabled,
      OLD.default_in_app,
      NEW.default_in_app,
      OLD.default_email,
      NEW.default_email
    );
    NEW.updated_at := clock_timestamp();
    NEW.updated_by := (SELECT auth.uid());
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS notification_event_types_audit
  ON public.notification_event_types;
CREATE TRIGGER notification_event_types_audit
  BEFORE UPDATE ON public.notification_event_types
  FOR EACH ROW
  EXECUTE FUNCTION public.audit_notification_event_type_change();

ALTER TABLE public.notification_event_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_event_type_audit ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS notification_event_types_platform_admin
  ON public.notification_event_types;
CREATE POLICY notification_event_types_platform_admin
  ON public.notification_event_types
  FOR ALL TO authenticated
  USING ((SELECT public.is_platform_admin()))
  WITH CHECK ((SELECT public.is_platform_admin()));

DROP POLICY IF EXISTS notification_event_type_audit_platform_admin
  ON public.notification_event_type_audit;
CREATE POLICY notification_event_type_audit_platform_admin
  ON public.notification_event_type_audit
  FOR SELECT TO authenticated
  USING ((SELECT public.is_platform_admin()));

REVOKE ALL ON TABLE public.notification_event_types FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.notification_event_type_audit FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.notification_event_types TO authenticated;
GRANT UPDATE (
  critical, enabled, default_in_app, default_email
) ON TABLE public.notification_event_types TO authenticated;
GRANT SELECT ON TABLE public.notification_event_type_audit TO authenticated;
GRANT ALL ON TABLE public.notification_event_types TO service_role;
GRANT ALL ON TABLE public.notification_event_type_audit TO service_role;

-- ---------------------------------------------------------------------------
-- Per-user channel preferences
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.user_notification_preferences (
  user_id uuid NOT NULL REFERENCES public.profiles (id) ON DELETE CASCADE,
  event_key text NOT NULL REFERENCES public.notification_event_types (event_key)
    ON DELETE CASCADE,
  in_app boolean NOT NULL,
  email boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, event_key)
);

COMMENT ON TABLE public.user_notification_preferences IS
  'Per-user in-app and email choices for each notification event (#235). '
  'Missing row means the event defaults (or profiles.email_on_new_message for new_message email).';

ALTER TABLE public.user_notification_preferences ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_notification_preferences_own
  ON public.user_notification_preferences;
CREATE POLICY user_notification_preferences_own
  ON public.user_notification_preferences
  FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

REVOKE ALL ON TABLE public.user_notification_preferences FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.user_notification_preferences TO authenticated;
GRANT UPDATE (in_app, email, updated_at)
  ON TABLE public.user_notification_preferences TO authenticated;
GRANT ALL ON TABLE public.user_notification_preferences TO service_role;

-- Preserve existing #191 opt-outs.
INSERT INTO public.user_notification_preferences (user_id, event_key, in_app, email)
SELECT p.id, 'new_message', true, false
FROM public.profiles AS p
WHERE p.email_on_new_message IS FALSE
ON CONFLICT (user_id, event_key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- In-app notifications
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_user_id uuid NOT NULL REFERENCES public.profiles (id) ON DELETE CASCADE,
  event_key text NOT NULL REFERENCES public.notification_event_types (event_key),
  dedupe_key text NOT NULL,
  href text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT notifications_href_internal CHECK (
    href LIKE '/%' AND href NOT LIKE '//%' AND char_length(href) <= 500
  ),
  CONSTRAINT notifications_dedupe_len CHECK (
    char_length(dedupe_key) BETWEEN 1 AND 200
  ),
  CONSTRAINT notifications_recipient_event_dedupe UNIQUE (
    recipient_user_id, event_key, dedupe_key
  )
);

COMMENT ON TABLE public.notifications IS
  'In-app notifications (#235). Separate from message threads. '
  'Users read and mark read only their own rows. Inserts are service_role / SECURITY DEFINER.';

CREATE INDEX IF NOT EXISTS notifications_recipient_created_idx
  ON public.notifications (recipient_user_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS notifications_recipient_unread_idx
  ON public.notifications (recipient_user_id)
  WHERE read_at IS NULL;

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS notifications_select_own ON public.notifications;
CREATE POLICY notifications_select_own
  ON public.notifications
  FOR SELECT TO authenticated
  USING (recipient_user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS notifications_update_own ON public.notifications;
CREATE POLICY notifications_update_own
  ON public.notifications
  FOR UPDATE TO authenticated
  USING (recipient_user_id = (SELECT auth.uid()))
  WITH CHECK (recipient_user_id = (SELECT auth.uid()));

REVOKE ALL ON TABLE public.notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.notifications TO authenticated;
GRANT UPDATE (read_at) ON TABLE public.notifications TO authenticated;
GRANT ALL ON TABLE public.notifications TO service_role;

CREATE OR REPLACE FUNCTION public.guard_notification_read_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.recipient_user_id IS DISTINCT FROM OLD.recipient_user_id
     OR NEW.event_key IS DISTINCT FROM OLD.event_key
     OR NEW.dedupe_key IS DISTINCT FROM OLD.dedupe_key
     OR NEW.href IS DISTINCT FROM OLD.href
     OR NEW.payload IS DISTINCT FROM OLD.payload
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'notifications may only change read_at'
      USING ERRCODE = '42501';
  END IF;
  IF OLD.read_at IS NOT NULL AND NEW.read_at IS DISTINCT FROM OLD.read_at THEN
    RAISE EXCEPTION 'read notifications stay read'
      USING ERRCODE = '42501';
  END IF;
  IF NEW.read_at IS NULL THEN
    RAISE EXCEPTION 'notifications cannot be marked unread'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS notifications_guard_read_at ON public.notifications;
CREATE TRIGGER notifications_guard_read_at
  BEFORE UPDATE ON public.notifications
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_notification_read_at();

-- ---------------------------------------------------------------------------
-- Delivery helpers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.notification_channel_enabled(
  p_user_id uuid,
  p_event_key text,
  p_channel text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_event public.notification_event_types%ROWTYPE;
  v_pref public.user_notification_preferences%ROWTYPE;
  v_role text;
  v_deleted timestamptz;
  v_legacy boolean;
BEGIN
  IF p_user_id IS NULL OR p_event_key IS NULL OR p_channel IS NULL THEN
    RETURN false;
  END IF;
  IF p_channel NOT IN ('in_app', 'email') THEN
    RETURN false;
  END IF;

  SELECT * INTO v_event
  FROM public.notification_event_types AS e
  WHERE e.event_key = p_event_key;
  IF NOT FOUND OR v_event.enabled IS NOT TRUE THEN
    RETURN false;
  END IF;

  SELECT r.code, p.deleted_at, p.email_on_new_message
  INTO v_role, v_deleted, v_legacy
  FROM public.profiles AS p
  INNER JOIN public.user_roles AS r ON r.id = p.role_id
  WHERE p.id = p_user_id;
  IF NOT FOUND OR v_deleted IS NOT NULL THEN
    RETURN false;
  END IF;
  IF NOT (v_role = ANY (v_event.roles)) THEN
    RETURN false;
  END IF;

  IF v_event.critical IS TRUE THEN
    RETURN true;
  END IF;

  SELECT * INTO v_pref
  FROM public.user_notification_preferences AS pref
  WHERE pref.user_id = p_user_id
    AND pref.event_key = p_event_key;

  IF FOUND THEN
    IF p_channel = 'in_app' THEN
      RETURN v_pref.in_app IS TRUE;
    END IF;
    RETURN v_pref.email IS TRUE;
  END IF;

  -- Legacy #191 opt-out only forces email off. A true/default column must not
  -- override the event default_email chosen by a platform admin.
  IF p_event_key = 'new_message' AND p_channel = 'email' AND v_legacy IS FALSE THEN
    RETURN false;
  END IF;

  IF p_channel = 'in_app' THEN
    RETURN v_event.default_in_app IS TRUE;
  END IF;
  RETURN v_event.default_email IS TRUE;
END;
$$;

COMMENT ON FUNCTION public.notification_channel_enabled(uuid, text, text) IS
  'True when an in-app notification or email should be sent for this user and event (#235). '
  'Disabled events send nothing. Critical events always send both channels.';

REVOKE ALL ON FUNCTION public.notification_channel_enabled(uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notification_channel_enabled(uuid, text, text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.emit_in_app_notification(
  p_recipient_user_id uuid,
  p_event_key text,
  p_dedupe_key text,
  p_href text,
  p_payload jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF NOT public._campy_is_trusted_profile_writer() THEN
    RAISE EXCEPTION 'emit_in_app_notification requires service_role'
      USING ERRCODE = '42501';
  END IF;
  IF NOT public.notification_channel_enabled(
    p_recipient_user_id, p_event_key, 'in_app'
  ) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.notifications (
    recipient_user_id, event_key, dedupe_key, href, payload
  ) VALUES (
    p_recipient_user_id,
    p_event_key,
    p_dedupe_key,
    p_href,
    COALESCE(p_payload, '{}'::jsonb)
  )
  ON CONFLICT (recipient_user_id, event_key, dedupe_key) DO NOTHING
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.emit_in_app_notification(uuid, text, text, text, jsonb) IS
  'Insert one in-app notification when the recipient may receive that channel (#235). service_role only.';

REVOKE ALL ON FUNCTION public.emit_in_app_notification(uuid, text, text, text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.emit_in_app_notification(uuid, text, text, text, jsonb)
  TO service_role;

CREATE OR REPLACE FUNCTION public.list_my_notification_settings()
RETURNS TABLE (
  event_key text,
  critical boolean,
  enabled boolean,
  locked boolean,
  in_app boolean,
  email boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_role text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'auth required' USING ERRCODE = '42501';
  END IF;

  SELECT r.code INTO v_role
  FROM public.profiles AS p
  INNER JOIN public.user_roles AS r ON r.id = p.role_id
  WHERE p.id = v_uid
    AND p.deleted_at IS NULL;
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'profile not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN QUERY
  SELECT
    e.event_key,
    e.critical,
    e.enabled,
    e.critical AS locked,
    CASE
      WHEN e.critical THEN true
      WHEN pref.user_id IS NOT NULL THEN pref.in_app
      ELSE e.default_in_app
    END AS in_app,
    CASE
      WHEN e.critical THEN true
      WHEN pref.user_id IS NOT NULL THEN pref.email
      WHEN e.event_key = 'new_message' AND p.email_on_new_message IS FALSE THEN false
      ELSE e.default_email
    END AS email
  FROM public.notification_event_types AS e
  INNER JOIN public.profiles AS p ON p.id = v_uid
  LEFT JOIN public.user_notification_preferences AS pref
    ON pref.user_id = v_uid AND pref.event_key = e.event_key
  WHERE v_role = ANY (e.roles)
  ORDER BY e.event_key;
END;
$$;

COMMENT ON FUNCTION public.list_my_notification_settings() IS
  'Settings grid for the signed-in user (#235). Does not expose the admin event table.';

REVOKE ALL ON FUNCTION public.list_my_notification_settings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_my_notification_settings() TO authenticated;

CREATE OR REPLACE FUNCTION public.save_my_notification_preference(
  p_event_key text,
  p_in_app boolean,
  p_email boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_role text;
  v_event public.notification_event_types%ROWTYPE;
  v_in_app boolean;
  v_email boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'auth required' USING ERRCODE = '42501';
  END IF;
  IF p_event_key IS NULL OR p_in_app IS NULL OR p_email IS NULL THEN
    RAISE EXCEPTION 'preference fields required' USING ERRCODE = '22023';
  END IF;

  SELECT r.code INTO v_role
  FROM public.profiles AS p
  INNER JOIN public.user_roles AS r ON r.id = p.role_id
  WHERE p.id = v_uid AND p.deleted_at IS NULL;
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'profile not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_event
  FROM public.notification_event_types AS e
  WHERE e.event_key = p_event_key;
  IF NOT FOUND OR NOT (v_role = ANY (v_event.roles)) THEN
    RAISE EXCEPTION 'unknown notification event' USING ERRCODE = '22023';
  END IF;

  v_in_app := CASE WHEN v_event.critical THEN true ELSE p_in_app END;
  v_email := CASE WHEN v_event.critical THEN true ELSE p_email END;

  INSERT INTO public.user_notification_preferences (
    user_id, event_key, in_app, email, updated_at
  ) VALUES (
    v_uid, p_event_key, v_in_app, v_email, clock_timestamp()
  )
  ON CONFLICT (user_id, event_key) DO UPDATE
    SET in_app = EXCLUDED.in_app,
        email = EXCLUDED.email,
        updated_at = clock_timestamp();

  IF p_event_key = 'new_message' THEN
    UPDATE public.profiles
    SET email_on_new_message = v_email
    WHERE id = v_uid;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.save_my_notification_preference(text, boolean, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_my_notification_preference(text, boolean, boolean)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_notification_read(p_notification_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'auth required' USING ERRCODE = '42501';
  END IF;
  UPDATE public.notifications
  SET read_at = clock_timestamp()
  WHERE id = p_notification_id
    AND recipient_user_id = v_uid
    AND read_at IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_notification_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_notification_read(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_all_notifications_read()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_n integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'auth required' USING ERRCODE = '42501';
  END IF;
  UPDATE public.notifications
  SET read_at = clock_timestamp()
  WHERE recipient_user_id = v_uid
    AND read_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_all_notifications_read() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_all_notifications_read() TO authenticated;

CREATE OR REPLACE FUNCTION public.count_unread_notifications()
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COUNT(*)::integer
  FROM public.notifications AS n
  WHERE n.recipient_user_id = (SELECT auth.uid())
    AND n.read_at IS NULL;
$$;

REVOKE ALL ON FUNCTION public.count_unread_notifications() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.count_unread_notifications() TO authenticated;

-- Soft-delete: drop this user's in-app notifications and channel prefs.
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
    email_on_new_message = true,
    role_id = v_guest_role_id,
    deleted_at = COALESCE(p.deleted_at, now()),
    updated_at = now()
  WHERE p.id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'profile not found'
      USING ERRCODE = 'P0002';
  END IF;

  DELETE FROM public.campground_bookmarks AS b
  WHERE b.user_id = p_user_id;

  IF to_regclass('public.notifications') IS NOT NULL THEN
    DELETE FROM public.notifications AS n
    WHERE n.recipient_user_id = p_user_id;
  END IF;

  IF to_regclass('public.user_notification_preferences') IS NOT NULL THEN
    DELETE FROM public.user_notification_preferences AS pref
    WHERE pref.user_id = p_user_id;
  END IF;

  IF to_regclass('public.campground_review_flags') IS NOT NULL THEN
    DELETE FROM public.campground_review_flags AS f
    WHERE f.reporter_id = p_user_id;
  END IF;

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
  'Soft-delete + strip PII + demote to user; reset email_booking_updates and '
  'email_on_new_message; clear campground_bookmarks, notifications, and '
  'notification preferences; delete all campground_review_flags (incl. actioned) '
  'for reporter privacy over audit; cancel open pending bookings '
  '(#80/#82/B6/#103/#235); clear campground_reviews.author_display_name (#102). '
  'service_role only.';

COMMIT;

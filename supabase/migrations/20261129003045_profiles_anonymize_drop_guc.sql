-- #80 / PR #81 follow-up: drop unused campy.profile_anonymize GUC path.
-- Anonymize is service_role-only → trusted-writer branch already covers email.
-- Add _campy_caller_is_live() for Phase D write RPCs (JWT may outlive Auth ban).

BEGIN;

CREATE OR REPLACE FUNCTION public._campy_caller_is_live()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles AS p
    WHERE p.id = (SELECT auth.uid())
      AND p.deleted_at IS NULL
  );
$$;

REVOKE ALL ON FUNCTION public._campy_caller_is_live() FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_caller_is_live() FROM anon;
GRANT EXECUTE ON FUNCTION public._campy_caller_is_live() TO authenticated;
GRANT EXECUTE ON FUNCTION public._campy_caller_is_live() TO service_role;

COMMENT ON FUNCTION public._campy_caller_is_live() IS
  'True when auth.uid() has a non-soft-deleted profile (#80/#81). Phase D write RPCs must refuse callers when false — access JWTs can outlive Auth ban until exp.';

CREATE OR REPLACE FUNCTION public.restrict_profile_role_id_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  platform_admin_role_id integer;
  other_admins integer;
  auth_email text;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'profiles.id is immutable'
      USING ERRCODE = '42501';
  END IF;

  -- Soft-deleted rows: only trusted writers may mutate (anonymize is service_role).
  IF OLD.deleted_at IS NOT NULL
     AND NOT public._campy_is_trusted_profile_writer() THEN
    RAISE EXCEPTION 'Cannot update a soft-deleted profile'
      USING ERRCODE = '42501';
  END IF;

  -- email is server-owned (Auth sync / trusted writers).
  -- supabase_auth_admin is NOT a general trusted writer (must not open role_id).
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    IF public._campy_is_trusted_profile_writer() THEN
      NULL;
    ELSIF session_user = 'supabase_auth_admin' THEN
      SELECT u.email
      INTO auth_email
      FROM auth.users AS u
      WHERE u.id = NEW.id;

      -- Allow only when the new profiles.email matches Auth (normalized the same
      -- way as signup/sync). Equivalent to matching auth.users.email when that
      -- value is non-null; covers NULL/placeholder when email-less.
      IF NEW.email IS NOT DISTINCT FROM public._campy_normalize_profile_email(NEW.id, auth_email) THEN
        NULL;
      ELSE
        RAISE EXCEPTION 'Only a trusted server path can change profiles.email'
          USING ERRCODE = '42501';
      END IF;
    ELSE
      RAISE EXCEPTION 'Only a trusted server path can change profiles.email'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.role_id IS DISTINCT FROM OLD.role_id THEN
    IF public._campy_is_trusted_profile_writer() THEN
      NULL; -- SQL Editor / service_role; still apply last-admin unless DB owner
    ELSIF public.is_platform_admin() THEN
      NULL; -- admin via set_user_role (SECURITY DEFINER) or future paths
    ELSE
      RAISE EXCEPTION 'Only platform_admin can change role_id'
        USING ERRCODE = '42501';
    END IF;

    -- Refuse leaving zero platform_admin profiles (except postgres/supabase_admin recovery).
    IF session_user NOT IN ('postgres', 'supabase_admin') THEN
      -- Serialize concurrent demotions. Advisory xact lock alone (no FOR UPDATE):
      -- the row being updated is already locked by the outer UPDATE; FOR UPDATE on
      -- other admin rows can deadlock (40P01). Under READ COMMITTED each statement
      -- gets a fresh snapshot, so COUNT after the lock sees committed demotions.
      -- Concurrent last-admin races should yield one success + one P0001 (not 40P01).
      PERFORM pg_advisory_xact_lock(hashtext('campy_platform_admin_roles'));

      SELECT r.id
      INTO platform_admin_role_id
      FROM public.user_roles AS r
      WHERE r.code = 'platform_admin'
      LIMIT 1;

      IF platform_admin_role_id IS NOT NULL
         AND OLD.role_id = platform_admin_role_id
         AND NEW.role_id IS DISTINCT FROM platform_admin_role_id THEN
        SELECT COUNT(*)::integer
        INTO other_admins
        FROM public.profiles AS p
        WHERE p.role_id = platform_admin_role_id
          AND p.id IS DISTINCT FROM OLD.id
          AND p.deleted_at IS NULL;

        IF other_admins = 0 THEN
          RAISE EXCEPTION 'cannot demote the last platform_admin'
            USING ERRCODE = 'P0001';
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.restrict_profile_role_id_change() IS
  'BEFORE UPDATE on profiles: lock id/email/role_id. Email: trusted writer or supabase_auth_admin sync. Soft-deleted rows refuse non-trusted updates. role_id: platform_admin or trusted writer; last-admin COUNT ignores deleted_at (#80).';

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
    bookmarked_campgrounds = NULL,
    role_id = v_guest_role_id,
    deleted_at = COALESCE(p.deleted_at, now()),
    updated_at = now()
  WHERE p.id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'profile not found'
      USING ERRCODE = 'P0002';
  END IF;
END;
$$;

COMMENT ON FUNCTION public.anonymize_profile_for_deletion(uuid) IS
  'Soft-delete + strip PII + demote to user role (#80). service_role only. Keep Auth ban/scrub in the same server action. New profiles PII columns must be cleared here.';

COMMIT;

-- #80: account deletion must anonymize/soft-delete profiles, not hard-delete.
-- bookings.user_id → profiles ON DELETE RESTRICT is intentional (keep history).
-- profiles.id → auth.users ON DELETE CASCADE, so auth.admin.deleteUser fails
-- when bookings exist — use anonymize_profile_for_deletion + ban Auth user.
-- Idempotent.

BEGIN;

-- ---------------------------------------------------------------------------
-- Soft-delete column (server-owned; not on authenticated UPDATE allow-list)
-- ---------------------------------------------------------------------------
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

COMMENT ON COLUMN public.profiles.deleted_at IS
  'Set by anonymize_profile_for_deletion (#80). NULL = active account. Hard-delete is not the erasure path when booking history must be kept.';

-- Keep grant helper fail-closed aware of the new server column.
CREATE OR REPLACE FUNCTION private.grant_profiles_authenticated_update_allowlist(
  p_expected_editable text[]
)
RETURNS text[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  known_server_cols text[] := ARRAY[
    'id',
    'role_id',
    'email',
    'created_at',
    'updated_at',
    'deleted_at'
  ];
  live_cols text[];
  grant_cols text[];
  missing_expected text[];
  unexpected_live text[];
  grant_list text;
  col text;
BEGIN
  IF p_expected_editable IS NULL
     OR coalesce(array_length(p_expected_editable, 1), 0) = 0 THEN
    RAISE EXCEPTION
      'grant_profiles_authenticated_update_allowlist: expected_editable must be non-empty'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT coalesce(array_agg(c.column_name::text ORDER BY c.column_name), ARRAY[]::text[])
  INTO live_cols
  FROM information_schema.columns AS c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'profiles';

  RAISE NOTICE 'profiles live columns: %', array_to_string(live_cols, ', ');

  SELECT coalesce(array_agg(c ORDER BY c), ARRAY[]::text[])
  INTO grant_cols
  FROM unnest(p_expected_editable) AS c
  WHERE c = ANY (live_cols);

  SELECT coalesce(array_agg(c ORDER BY c), ARRAY[]::text[])
  INTO missing_expected
  FROM unnest(p_expected_editable) AS c
  WHERE NOT (c = ANY (live_cols));

  IF coalesce(array_length(missing_expected, 1), 0) > 0 THEN
    RAISE NOTICE
      'Expected editable profiles columns missing on live (skipped): %',
      array_to_string(missing_expected, ', ');
  END IF;

  SELECT coalesce(array_agg(c ORDER BY c), ARRAY[]::text[])
  INTO unexpected_live
  FROM unnest(live_cols) AS c
  WHERE NOT (c = ANY (known_server_cols) OR c = ANY (p_expected_editable));

  IF coalesce(array_length(unexpected_live, 1), 0) > 0 THEN
    RAISE EXCEPTION
      'Unexpected profiles columns (add to expected_editable allow-list or known_server_cols before GRANT): %',
      array_to_string(unexpected_live, ', ')
      USING ERRCODE = 'P0001';
  END IF;

  IF coalesce(array_length(grant_cols, 1), 0) = 0 THEN
    RAISE EXCEPTION
      'No profiles columns in expected_editable ∩ live; live cols were: %',
      array_to_string(live_cols, ', ')
      USING ERRCODE = 'P0001';
  END IF;

  FOREACH col IN ARRAY live_cols
  LOOP
    EXECUTE format(
      'REVOKE UPDATE (%I) ON TABLE public.profiles FROM authenticated',
      col
    );
  END LOOP;

  SELECT string_agg(format('%I', c), ', ' ORDER BY c)
  INTO grant_list
  FROM unnest(grant_cols) AS c;

  RAISE NOTICE 'Final GRANT UPDATE (%) ON public.profiles TO authenticated', grant_list;
  EXECUTE format(
    'GRANT UPDATE (%s) ON TABLE public.profiles TO authenticated',
    grant_list
  );

  RETURN grant_cols;
END;
$$;

COMMENT ON FUNCTION private.grant_profiles_authenticated_update_allowlist(text[]) IS
  'Fail-closed: GRANT UPDATE (expected_editable ∩ live) on public.profiles TO authenticated. Unexpected live cols RAISE. known_server_cols includes deleted_at (#80).';

SELECT private.grant_profiles_authenticated_update_allowlist(
  ARRAY[
    'full_name',
    'default_rig_length',
    'preferred_rig_unit',
    'preferred_site_type_id',
    'notification_preferences',
    'bookmarked_campgrounds'
  ]
);

-- ---------------------------------------------------------------------------
-- Email lock: allow anonymize path via transaction-local GUC
-- ---------------------------------------------------------------------------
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

  -- email is server-owned (Auth sync / trusted writers / anonymize GUC).
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    IF public._campy_is_trusted_profile_writer() THEN
      NULL;
    ELSIF current_setting('campy.profile_anonymize', true) = '1' THEN
      NULL; -- set only inside anonymize_profile_for_deletion
    ELSIF session_user = 'supabase_auth_admin' THEN
      SELECT u.email
      INTO auth_email
      FROM auth.users AS u
      WHERE u.id = NEW.id;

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
      NULL;
    ELSIF public.is_platform_admin() THEN
      NULL;
    ELSE
      RAISE EXCEPTION 'Only platform_admin can change role_id'
        USING ERRCODE = '42501';
    END IF;

    IF session_user NOT IN ('postgres', 'supabase_admin') THEN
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
          AND p.id IS DISTINCT FROM OLD.id;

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
  'BEFORE UPDATE on profiles: lock id/email/role_id. Email: trusted writer, campy.profile_anonymize=1 (#80), or supabase_auth_admin sync. role_id: platform_admin or trusted writer; last-admin guard.';

-- ---------------------------------------------------------------------------
-- Clearer hard-delete failure when bookings pin the profile
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reject_profile_delete_when_bookings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.bookings AS b
    WHERE b.user_id = OLD.id
  ) THEN
    RAISE EXCEPTION
      'Cannot hard-delete profile % while bookings exist; call anonymize_profile_for_deletion (#80)',
      OLD.id
      USING ERRCODE = '23503';
  END IF;
  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.reject_profile_delete_when_bookings() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reject_profile_delete_when_bookings() FROM anon;
REVOKE ALL ON FUNCTION public.reject_profile_delete_when_bookings() FROM authenticated;

COMMENT ON FUNCTION public.reject_profile_delete_when_bookings() IS
  'BEFORE DELETE on profiles: fail closed with a clear message when bookings reference the row (#80). RESTRICT remains defense in depth.';

DROP TRIGGER IF EXISTS trg_reject_profile_delete_when_bookings ON public.profiles;
CREATE TRIGGER trg_reject_profile_delete_when_bookings
  BEFORE DELETE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.reject_profile_delete_when_bookings();

-- ---------------------------------------------------------------------------
-- Anonymize / soft-delete RPC (delete-account + admin erasure path)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.anonymize_profile_for_deletion(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller uuid;
  v_is_admin boolean;
  v_is_service boolean;
  v_anon_email text;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required'
      USING ERRCODE = '22023';
  END IF;

  v_caller := auth.uid();
  v_is_admin := COALESCE(public.is_platform_admin(), false);
  v_is_service := public._campy_is_trusted_profile_writer();

  IF NOT v_is_service
     AND NOT v_is_admin
     AND (v_caller IS NULL OR v_caller IS DISTINCT FROM p_user_id) THEN
    RAISE EXCEPTION 'Not allowed to anonymize this profile'
      USING ERRCODE = '42501';
  END IF;

  -- Refuse erasing the last platform_admin (same advisory lock as role demotion).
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

  v_anon_email := 'deleted-' || p_user_id::text || '@anonymized.invalid';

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
    deleted_at = COALESCE(p.deleted_at, now()),
    updated_at = now()
  WHERE p.id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'profile not found'
      USING ERRCODE = 'P0002';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.anonymize_profile_for_deletion(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.anonymize_profile_for_deletion(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.anonymize_profile_for_deletion(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.anonymize_profile_for_deletion(uuid) TO service_role;

COMMENT ON FUNCTION public.anonymize_profile_for_deletion(uuid) IS
  'Soft-delete + strip PII on profiles (#80). Own row, platform_admin, or service_role. Keep the row for bookings FK. App must ban/anonymize auth.users afterward — never auth.admin.deleteUser when history must be kept.';

COMMENT ON COLUMN public.bookings.user_id IS
  'Guest who made the booking. NOT NULL; FK → profiles(id) ON DELETE RESTRICT (#55/#80). Hard-delete blocked; use anonymize_profile_for_deletion.';

COMMENT ON TABLE public.bookings IS
  'Guest reservations. RLS (#55): own-row / park-owner / platform_admin SELECT; anon revoked; no client write grants (Phase D RPC). Overlap EXCLUDE pending/confirmed (#80). FK user_id → profiles ON DELETE RESTRICT — anonymize, do not hard-delete.';

COMMIT;

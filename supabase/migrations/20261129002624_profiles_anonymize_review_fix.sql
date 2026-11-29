-- #80 / PR #81 review: harden anonymize path + align last-admin / email sync.
-- Forward-only; do not rewrite 20261129001953. Idempotent.

BEGIN;

-- ---------------------------------------------------------------------------
-- Shared tombstone email helper (profile + Auth scrub must match)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._campy_anonymized_email(p_user_id uuid)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
STRICT
SET search_path = ''
AS $$
  SELECT 'deleted-' || p_user_id::text || '@anonymized.invalid';
$$;

REVOKE ALL ON FUNCTION public._campy_anonymized_email(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_anonymized_email(uuid) FROM anon;
REVOKE ALL ON FUNCTION public._campy_anonymized_email(uuid) FROM authenticated;

COMMENT ON FUNCTION public._campy_anonymized_email(uuid) IS
  'Tombstone profiles/auth email for account erasure (#80). Keep Auth Admin scrub in sync.';

-- ---------------------------------------------------------------------------
-- Soft-deleted admins are not admins
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_platform_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles AS p
    INNER JOIN public.user_roles AS r ON r.id = p.role_id
    WHERE p.id = (SELECT auth.uid())
      AND r.code = 'platform_admin'
      AND p.deleted_at IS NULL
  );
$$;

COMMENT ON FUNCTION public.is_platform_admin() IS
  'True when auth.uid() has role platform_admin and profiles.deleted_at IS NULL (#80).';

-- ---------------------------------------------------------------------------
-- Auth email sync: never overwrite anonymized profiles
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_email_on_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.email IS NOT DISTINCT FROM OLD.email THEN
    RETURN NEW;
  END IF;

  UPDATE public.profiles AS p
  SET email = public._campy_normalize_profile_email(NEW.id, NEW.email)
  WHERE p.id = NEW.id
    AND p.deleted_at IS NULL;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.sync_email_on_update() IS
  'AFTER UPDATE OF email ON auth.users: sync profiles.email unless soft-deleted (#80).';

-- ---------------------------------------------------------------------------
-- Email / role lock: tombstone-only GUC bypass; last-admin ignores deleted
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
  tombstone text;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'profiles.id is immutable'
      USING ERRCODE = '42501';
  END IF;

  -- Soft-deleted rows: only trusted writers / anonymize path may mutate.
  IF OLD.deleted_at IS NOT NULL
     AND NOT public._campy_is_trusted_profile_writer()
     AND current_setting('campy.profile_anonymize', true) IS DISTINCT FROM '1' THEN
    RAISE EXCEPTION 'Cannot update a soft-deleted profile'
      USING ERRCODE = '42501';
  END IF;

  -- email is server-owned (Auth sync / trusted writers / anonymize GUC).
  -- supabase_auth_admin is NOT a general trusted writer (must not open role_id).
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    IF public._campy_is_trusted_profile_writer() THEN
      NULL;
    ELSIF current_setting('campy.profile_anonymize', true) = '1' THEN
      -- GUC bypass only writes the tombstone + soft-delete; not an arbitrary email.
      tombstone := public._campy_anonymized_email(NEW.id);
      IF NEW.email IS DISTINCT FROM tombstone
         OR NEW.deleted_at IS NULL THEN
        RAISE EXCEPTION 'anonymize GUC may only set tombstone email with deleted_at'
          USING ERRCODE = '42501';
      END IF;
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
  'BEFORE UPDATE on profiles: lock id/email/role_id. Email: trusted writer, tombstone-only campy.profile_anonymize=1 (#80), or supabase_auth_admin sync. Soft-deleted rows refuse client updates. role_id: platform_admin or trusted writer; last-admin COUNT ignores deleted_at.';

-- ---------------------------------------------------------------------------
-- Anonymize: service_role only; demote role; clear GUC; shared tombstone
-- ---------------------------------------------------------------------------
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
  -- Do not grant EXECUTE to authenticated — half-erasure leaves a signed-in user.
  IF NOT public._campy_is_trusted_profile_writer() THEN
    RAISE EXCEPTION 'anonymize_profile_for_deletion requires service_role'
      USING ERRCODE = '42501';
  END IF;

  -- Refuse erasing the last live platform_admin (same advisory lock as role demotion).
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

  PERFORM set_config('campy.profile_anonymize', '1', true);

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

  -- Clear GUC so later statements in the same txn cannot change arbitrary emails.
  PERFORM set_config('campy.profile_anonymize', '', true);
END;
$$;

REVOKE ALL ON FUNCTION public.anonymize_profile_for_deletion(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.anonymize_profile_for_deletion(uuid) FROM anon;
REVOKE ALL ON FUNCTION public.anonymize_profile_for_deletion(uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.anonymize_profile_for_deletion(uuid) TO service_role;

COMMENT ON FUNCTION public.anonymize_profile_for_deletion(uuid) IS
  'Soft-delete + strip PII + demote to user role (#80). service_role only. Keep Auth ban/scrub in the same server action. New profiles PII columns must be cleared here.';

COMMENT ON FUNCTION private.grant_profiles_authenticated_update_allowlist(text[]) IS
  'Fail-closed: GRANT UPDATE (expected_editable ∩ live) on public.profiles TO authenticated. Unexpected live cols RAISE. known_server_cols includes deleted_at (#80). New PII / editable columns must also be cleared in anonymize_profile_for_deletion.';

COMMENT ON TABLE public.booking_statuses IS
  'Lookup: pending | confirmed | cancelled | refunded. bookings_no_overlap EXCLUDE (#80) bakes pending+confirmed ids at migration time — rebuild that constraint when adding statuses that should block dates. Pending TTL/sweeper parked for Phase D create RPC.';

COMMENT ON CONSTRAINT bookings_no_overlap ON public.bookings IS
  'No overlapping pending/confirmed stays on the same site (#80). Half-open daterange [check_in, check_out). Status ids baked at apply; rebuild when occupancy statuses change. Pending hold TTL → Phase D.';

COMMIT;

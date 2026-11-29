-- #80 / PR #81: clarify soft-deleted caller checks for Phase D write RPCs.

BEGIN;

COMMENT ON FUNCTION public._campy_caller_is_live() IS
  'True when auth.uid() has a non-soft-deleted profile. JWT-only: false for service_role / SQL Editor (auth.uid() NULL). Phase D write RPCs should use _campy_write_caller_allowed() instead of this alone.';

CREATE OR REPLACE FUNCTION public._campy_write_caller_allowed()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public._campy_is_trusted_profile_writer()
      OR public._campy_caller_is_live();
$$;

REVOKE ALL ON FUNCTION public._campy_write_caller_allowed() FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_write_caller_allowed() FROM anon;
GRANT EXECUTE ON FUNCTION public._campy_write_caller_allowed() TO authenticated;
GRANT EXECUTE ON FUNCTION public._campy_write_caller_allowed() TO service_role;

COMMENT ON FUNCTION public._campy_write_caller_allowed() IS
  'Phase D write-RPC gate (#80/#81): service_role/trusted writers OR a live (non-soft-deleted) JWT user. Prefer this over _campy_caller_is_live() alone.';

COMMENT ON FUNCTION public.restrict_profile_role_id_change() IS
  'BEFORE UPDATE on profiles: lock id/email/role_id. Email: trusted writer or supabase_auth_admin sync. Soft-deleted rows refuse non-trusted updates. role_id: platform_admin or trusted writer; last-admin COUNT excludes soft-deleted profiles (#80).';

COMMENT ON FUNCTION public.anonymize_profile_for_deletion(uuid) IS
  'Soft-delete + strip PII + demote to user role (#80). service_role only. Keep Auth ban/scrub in the same server action. New profiles PII columns must be cleared here. Last-admin guard excludes soft-deleted profiles.';

COMMIT;

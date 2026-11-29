-- #80 / PR #81: target-profile live check for trusted write paths.

BEGIN;

CREATE OR REPLACE FUNCTION public._campy_profile_is_live(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles AS p
    WHERE p.id = p_user_id
      AND p.deleted_at IS NULL
  );
$$;

REVOKE ALL ON FUNCTION public._campy_profile_is_live(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_profile_is_live(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public._campy_profile_is_live(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public._campy_profile_is_live(uuid) TO service_role;

COMMENT ON FUNCTION public._campy_profile_is_live(uuid) IS
  'True when the given profile exists and deleted_at IS NULL (#80/#81). Phase D write RPCs that take p_user_id (admin/webhook/cron) must refuse when false — _campy_write_caller_allowed alone does not check the target.';

COMMENT ON FUNCTION public._campy_write_caller_allowed() IS
  'Phase D write-RPC gate (#80/#81): service_role/trusted writers OR a live JWT user. Pair with _campy_profile_is_live(p_user_id) when the RPC acts on behalf of a guest.';

COMMIT;

-- Issue 198: lock search_path on the four functions the security advisor
-- flagged as mutable, and drop unused anon EXECUTE on current_user_role_code().
-- ALTER FUNCTION SET search_path keeps each body identical.
-- Leave issue 198 open. Apply this file only after merge.

BEGIN;

ALTER FUNCTION public._campy_booking_status_id(text)
  SET search_path = '';

ALTER FUNCTION public.campground_text_matches(text, text, text, text, text)
  SET search_path = '';

ALTER FUNCTION public._campy_normalize_owner_reply(text)
  SET search_path = '';

ALTER FUNCTION public.update_timestamp()
  SET search_path = '';

COMMENT ON FUNCTION public._campy_booking_status_id(text) IS
  'Lookup booking_statuses.id by name (#82). SECURITY INVOKER; EXECUTE service_role '
  'only. Called from DEFINER triggers/RPCs. search_path locked (#198).';

COMMENT ON FUNCTION public.campground_text_matches(text, text, text, text, text) IS
  'Guest text match: unaccent ILIKE on indexed exprs; <% typo path. '
  'Callers MUST run public.campground_search_prepare() first so '
  'word_similarity_threshold=0.45 (#24/#39). search_path locked (#198); '
  'SET search_path may prevent SQL inlining.';

COMMENT ON FUNCTION public._campy_normalize_owner_reply(text) IS
  'Normalize owner_reply: CRLF→LF, Unicode spaces→space, strip ZWSP/WJ/BOM '
  '(keep ZWNJ/ZWJ in stored text); ZWJ/ZWNJ/space-only → NULL. L2.5 (#118). '
  'search_path locked (#198).';

COMMENT ON FUNCTION public.update_timestamp() IS
  'Legacy BEFORE UPDATE helper that stamps NEW.updated_at. No live triggers '
  'currently attach it. search_path locked (#198).';

-- current_user_role_code() is SECURITY DEFINER. Live callers:
--   * authenticated RLS on commission_types
--   * restrict_campground_updates (SECURITY DEFINER trigger)
-- No anon RLS policy, view, or guest RPC needs EXECUTE. The app reads roles
-- from profiles / user_roles, not this RPC. PUBLIC still holds EXECUTE, so
-- revoke PUBLIC as well as anon; keep authenticated and service_role.
REVOKE ALL ON FUNCTION public.current_user_role_code() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.current_user_role_code() FROM anon;
GRANT EXECUTE ON FUNCTION public.current_user_role_code() TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_user_role_code() TO service_role;

COMMENT ON FUNCTION public.current_user_role_code() IS
  'Role code for auth.uid() from profiles/user_roles. SECURITY DEFINER. '
  'EXECUTE authenticated + service_role; anon revoked (#198) — guest pages '
  'do not call this helper. Authenticated commission_types RLS and the '
  'restrict_campground_updates trigger still need it.';

COMMIT;

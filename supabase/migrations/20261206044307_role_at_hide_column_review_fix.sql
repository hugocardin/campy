-- #103d review_fix. Live stamp: 20261206044307 (MCP apply_migration).
-- REVOKE ALL on hidden_by_role; document dual-role elevated + no backfill.
-- Does NOT redefine set_campground_review_hidden body (keeps hide_rate_limited /
-- scoped reopen / elevated dismiss). Leave #103 open.
-- Parked on #103: unhide auth via hidden_by_role (demoted admin); historical
-- backfill heuristic; strict CHECK requiring role on every new hide.

BEGIN;

REVOKE ALL (hidden_by_role) ON TABLE public.campground_reviews FROM PUBLIC;
REVOKE ALL (hidden_by_role) ON TABLE public.campground_reviews FROM anon;
REVOKE ALL (hidden_by_role) ON TABLE public.campground_reviews FROM authenticated;

COMMENT ON COLUMN public.campground_reviews.hidden_by_role IS
  'Role at hide time: owner (non-elevated park-owner path) or elevated '
  '(is_support_admin). When the caller is both park owner and support admin, '
  'elevated wins — same as hide path (no owner_hide_audit / no owner rate '
  'cap). Durable vs demotion/delete of hidden_by. Cleared on unhide. NULL '
  'when public. Pre-#103d hides stay NULL permanently (no backfill; live '
  'hidden count was 0 at apply) (#103/#115/#103d).';

COMMENT ON FUNCTION public.set_campground_review_hidden(uuid, boolean, text) IS
  'Hide/unhide for park owner / admin / platform_admin (#103/#115/L2.4/#117/#119/#103d). '
  'Hide requires a non-empty reason. Owner may only unhide own hides; support '
  'admin may unhide any. Hide marks open flags actioned (only this path sets '
  'actioned); non-elevated owner hide APPENDS owner_hide_audit (max 5 per '
  'review+owner per hour; DETAIL hide_rate_limited) and stamps '
  'hidden_by_role=owner; elevated hide stamps hidden_by_role=elevated (no '
  'audit row). Dual-role callers use elevated. Unhide dismisses open '
  'owner_hide_audit only and clears hidden_by_role. Owner unhide dismisses '
  'the callers own actioned source=report and reopens other actioned '
  'source=report filed after the last edit and at/before that hide. '
  'Support-admin unhide dismisses actioned source=report (prevents later '
  'owner reopen). Canonical hide RPC — additive role-at-hide only; do not '
  'clobber hide_rate_limited / scoped reopen / elevated dismiss.';

COMMIT;

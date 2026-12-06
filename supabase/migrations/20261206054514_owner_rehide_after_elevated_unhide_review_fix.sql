-- #126 review_fix for L2.4a. Leave #103 open.
-- REVOKE ALL on elevated_unhide_at (match hidden_by_role 044307); clarify
-- column comment: permanent until guest edit, survives owner change;
-- scoped to elevated unhide only (dismiss does not stamp); "edit" =
-- any distinct rating/body after normalize.
-- Live stamp: 20261206054514 (MCP apply_migration). Do not rename.

BEGIN;

REVOKE ALL (elevated_unhide_at) ON TABLE public.campground_reviews FROM PUBLIC;
REVOKE ALL (elevated_unhide_at) ON TABLE public.campground_reviews FROM anon;
REVOKE ALL (elevated_unhide_at) ON TABLE public.campground_reviews FROM authenticated;

COMMENT ON COLUMN public.campground_reviews.elevated_unhide_at IS
  'Set only when a support admin unhides via set_campground_review_hidden '
  '(Hugo L2.4a). While non-NULL, any park owner cannot hide again — permanent '
  'until the guest clears it, and survives campground ownership transfer '
  '(per-review gate, not per-hider). Cleared only by a successful guest '
  'content write: any distinct rating/body after normalize (not dismiss_flags; '
  'not elevated hide). NULL = no gate. dismiss_campground_review_flags does '
  'not stamp. Dual-role owner+admin out of product scope (#103 L2.4a).';

COMMENT ON FUNCTION public.campground_reviews_before_write() IS
  'INSERT eligibility + UPDATE freeze. Hide cols (incl. hidden_by_role, '
  'elevated_unhide_at) via campy.review_moderate; owner_reply via '
  'campy.review_owner_reply. Guest rating/body edit (row owner, not trusted, '
  'not moderate/owner_reply GUC) clears elevated_unhide_at — any distinct '
  'normalized rating/body, not a material-diff check (Hugo L2.4a). '
  'Park-owner-only reply; freeze owner_replied_by (#103/#115/#118/#103d/L2.4a).';

COMMIT;

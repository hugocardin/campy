-- #129: Drop dangling service_role EXECUTE on guest dated-search helpers.
-- service_role has no USAGE on search_private, so a dated search under the
-- service key already fails with permission denied for schema. Guest-only
-- search is intentional (no service-role caller today).
-- Leave #129 / #107 open.
-- Live stamp: 20261206204120 (MCP apply_migration). Do not rename.

BEGIN;

REVOKE ALL ON FUNCTION search_private.site_stay_is_free(uuid, date, date)
  FROM service_role;

REVOKE ALL ON FUNCTION public.search_campgrounds(
  text,
  text[],
  smallint[],
  boolean,
  boolean,
  boolean,
  text,
  numeric,
  text,
  text[],
  numeric,
  text[],
  text,
  text,
  integer,
  date,
  date,
  integer
) FROM service_role;

REVOKE ALL ON FUNCTION public.search_campgrounds_near(
  double precision,
  double precision,
  double precision,
  text,
  text[],
  smallint[],
  boolean,
  boolean,
  boolean,
  text,
  numeric,
  text,
  text[],
  numeric,
  text[],
  text,
  text,
  integer,
  date,
  date,
  integer
) FROM service_role;

COMMENT ON FUNCTION search_private.site_stay_is_free(uuid, date, date) IS
  'D8: true when site belongs to an active park and is free of live '
  'pending/confirmed bookings (expired holds ignored) and availability '
  'blocks for half-open [check_in, check_out). SECURITY DEFINER; boolean '
  'only. Not PostgREST-exposed (search_private). status_id IN (1, 2) matches '
  'bookings_no_overlap seed ids — migration guards those ids. EXECUTE for '
  'anon/authenticated only (no service_role; guest search path, #129).';

COMMENT ON FUNCTION public.search_campgrounds(
  text,
  text[],
  smallint[],
  boolean,
  boolean,
  boolean,
  text,
  numeric,
  text,
  text[],
  numeric,
  text[],
  text,
  text,
  integer,
  date,
  date,
  integer
) IS
  'Guest campground search. Returns average_rating/review_count for list '
  'cards. sort_key=rating joins v_campground_review_stats early for ORDER BY; '
  'other sorts LATERAL-aggregate only the limited rows. review_count '
  'coalesced to 0. Plain average is A26 MVP. EXECUTE for anon/authenticated '
  'only (no service_role; guest search path, #129).';

COMMENT ON FUNCTION public.search_campgrounds_near(
  double precision,
  double precision,
  double precision,
  text,
  text[],
  smallint[],
  boolean,
  boolean,
  boolean,
  text,
  numeric,
  text,
  text[],
  numeric,
  text[],
  text,
  text,
  integer,
  date,
  date,
  integer
) IS
  'Guest near search. Returns average_rating/review_count for list cards. '
  'sort_key=rating joins stats early for ORDER BY; other sorts LATERAL on '
  'limited rows. review_count coalesced to 0. Distance default. EXECUTE for '
  'anon/authenticated only (no service_role; guest search path, #129).';

COMMIT;

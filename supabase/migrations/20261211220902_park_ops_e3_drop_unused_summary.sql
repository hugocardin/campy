-- E3 follow-up: drop unused campground_occupancy_summary.
-- App derives park totals from campground_occupancy_by_site via TS
-- (summarizeOccupancySites). Keeping the SQL summary would duplicate rules.
-- Idempotent.

BEGIN;

DROP FUNCTION IF EXISTS public.campground_occupancy_summary(uuid, date, date);

COMMIT;

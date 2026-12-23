-- Restore create_booking EXECUTE denial for anon.
-- Later recreations revoked PUBLIC only. Default privileges still grant
-- EXECUTE to anon, and a trusted SQL session can then book for a guest.
-- Leave issue 167 open.

BEGIN;

REVOKE ALL ON FUNCTION public.create_booking(
  uuid, date, date, uuid, integer, integer, smallint[], integer
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_booking(
  uuid, date, date, uuid, integer, integer, smallint[], integer
) FROM anon;
GRANT EXECUTE ON FUNCTION public.create_booking(
  uuid, date, date, uuid, integer, integer, smallint[], integer
) TO authenticated, service_role;

COMMIT;

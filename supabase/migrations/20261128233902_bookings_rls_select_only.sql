-- #55 review: close client write surface before Phase D RPCs.
-- Live 20261128233404 granted INSERT/UPDATE + guest write policies; that lets any
-- signed-in user forge status/price/Stripe and grief currency lock. Converge to
-- SELECT-only + my_owned_site_ids() owner policy + dates CHECK.
-- Idempotent. Do not rewrite 20261128233404 — that file is the live-applied body.

BEGIN;

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_dates_chk;

ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_dates_chk
  CHECK (check_out > check_in);

COMMENT ON CONSTRAINT bookings_dates_chk ON public.bookings IS
  'Stay must be at least one night. Overlap / double-booking EXCLUDE deferred to Phase D write PR (#55).';

COMMENT ON COLUMN public.bookings.user_id IS
  'Guest who made the booking. NOT NULL; FK → profiles(id) ON DELETE RESTRICT (#55). Intentional: hard-deleting a profile/user with bookings fails — anonymize or soft-delete instead.';

CREATE OR REPLACE FUNCTION public.my_owned_site_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT s.id
  FROM public.sites AS s
  INNER JOIN public.campgrounds AS c ON c.id = s.campground_id
  WHERE c.owner_id = (SELECT auth.uid());
$$;

REVOKE ALL ON FUNCTION public.my_owned_site_ids() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.my_owned_site_ids() FROM anon;
GRANT EXECUTE ON FUNCTION public.my_owned_site_ids() TO authenticated;

COMMENT ON FUNCTION public.my_owned_site_ids() IS
  'Site ids for campgrounds owned by auth.uid(). SECURITY DEFINER for bookings RLS owner SELECT (#55 / Phase E stub).';

DROP POLICY IF EXISTS bookings_select_own ON public.bookings;
DROP POLICY IF EXISTS bookings_insert_own ON public.bookings;
DROP POLICY IF EXISTS bookings_update_own ON public.bookings;
DROP POLICY IF EXISTS bookings_select_park_owner ON public.bookings;
DROP POLICY IF EXISTS bookings_select_platform_admin ON public.bookings;
DROP POLICY IF EXISTS bookings_insert_platform_admin ON public.bookings;
DROP POLICY IF EXISTS bookings_update_platform_admin ON public.bookings;
DROP POLICY IF EXISTS bookings_delete_platform_admin ON public.bookings;

DROP FUNCTION IF EXISTS public.is_site_park_owner(uuid);

CREATE POLICY bookings_select_own ON public.bookings
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

CREATE POLICY bookings_select_park_owner ON public.bookings
  FOR SELECT TO authenticated
  USING (site_id IN (SELECT public.my_owned_site_ids()));

CREATE POLICY bookings_select_platform_admin ON public.bookings
  FOR SELECT TO authenticated
  USING ((SELECT public.is_platform_admin()));

REVOKE ALL ON TABLE public.bookings FROM anon, authenticated;

-- Guest-visible columns only (no commission / Stripe — see guest_no_commission).
GRANT SELECT (
  id,
  user_id,
  site_id,
  check_in,
  check_out,
  nights,
  total_price,
  status_id,
  created_at,
  updated_at
) ON TABLE public.bookings TO authenticated;

COMMENT ON TABLE public.bookings IS
  'Guest reservations. RLS (#55): own-row / park-owner / platform_admin SELECT; anon revoked; no client write grants (Phase D RPC). Authenticated SELECT omits commission_amount + Stripe ids. FK user_id → profiles ON DELETE RESTRICT.';

COMMIT;

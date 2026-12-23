-- #196 slice 1: park-ops bookings SELECT for support admin, plus a gated
-- listing RPC that returns stay rows and guest name/email for one park.
-- Profiles stay own-row SELECT; guest contact is only returned after
-- can_manage_campground. Idempotent. Do not apply to shared/live Supabase
-- from this PR — apply after merge.

BEGIN;

-- Support admin (role admin) shares park ops with platform_admin (any park).
-- Park owners keep bookings_select_park_owner. Guests keep own-row SELECT.
DROP POLICY IF EXISTS bookings_select_support_admin ON public.bookings;

CREATE POLICY bookings_select_support_admin ON public.bookings
  FOR SELECT TO authenticated
  USING ((SELECT public.is_support_admin()));

COMMENT ON POLICY bookings_select_support_admin ON public.bookings IS
  'Support admin (admin|platform_admin, live profile) may SELECT bookings for any park (#196).';

COMMENT ON TABLE public.bookings IS
  'Guest reservations. RLS (#55/#196): own-row / park-owner / support-admin SELECT; anon revoked; no client write grants — use create_booking / simulate_booking_payment (D5). Overlap EXCLUDE pending/confirmed (#80). Pending hold TTL + sweeper (#82). Availability blocks (#86). FK user_id → profiles ON DELETE RESTRICT — anonymize, do not hard-delete.';

CREATE OR REPLACE FUNCTION public.list_campground_bookings_for_ops(
  p_campground_id uuid
)
RETURNS TABLE (
  id uuid,
  user_id uuid,
  site_id uuid,
  site_name text,
  check_in date,
  check_out date,
  nights integer,
  total_price numeric,
  status_name text,
  hold_expires_at timestamptz,
  pending_since timestamptz,
  guest_count integer,
  adult_count integer,
  child_ages smallint[],
  age_bands_snapshot jsonb,
  pet_count integer,
  pet_fee_snapshot jsonb,
  pricing_rules_snapshot jsonb,
  created_at timestamptz,
  guest_full_name text,
  guest_email text,
  guest_deleted boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_campground_id IS NULL OR NOT public.can_manage_campground(p_campground_id) THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.campgrounds AS c
    WHERE c.id = p_campground_id
  ) THEN
    RAISE EXCEPTION 'campground not found'
      USING ERRCODE = 'P0002';
  END IF;

  RETURN QUERY
  SELECT
    b.id,
    b.user_id,
    b.site_id,
    s.name,
    b.check_in,
    b.check_out,
    b.nights,
    b.total_price,
    bs.name,
    b.hold_expires_at,
    b.pending_since,
    b.guest_count::integer,
    b.adult_count::integer,
    b.child_ages,
    b.age_bands_snapshot,
    b.pet_count::integer,
    b.pet_fee_snapshot,
    b.pricing_rules_snapshot,
    b.created_at,
    CASE
      WHEN p.deleted_at IS NOT NULL THEN NULL
      ELSE NULLIF(btrim(p.full_name), '')
    END,
    CASE
      WHEN p.deleted_at IS NOT NULL THEN NULL
      ELSE NULLIF(btrim(p.email), '')
    END,
    (p.deleted_at IS NOT NULL)
  FROM public.bookings AS b
  INNER JOIN public.sites AS s ON s.id = b.site_id
  INNER JOIN public.booking_statuses AS bs ON bs.id = b.status_id
  LEFT JOIN public.profiles AS p ON p.id = b.user_id
  WHERE s.campground_id = p_campground_id
  ORDER BY b.check_in DESC, b.created_at DESC, b.id DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_campground_bookings_for_ops(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_campground_bookings_for_ops(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.list_campground_bookings_for_ops(uuid)
  TO authenticated;

COMMENT ON FUNCTION public.list_campground_bookings_for_ops(uuid) IS
  'Park-ops booking list for one campground (#196). Requires can_manage_campground. '
  'Returns stay, party, amount snapshots, and guest name/email unless the profile is soft-deleted. '
  'Profiles SELECT stays own-row.';

COMMIT;

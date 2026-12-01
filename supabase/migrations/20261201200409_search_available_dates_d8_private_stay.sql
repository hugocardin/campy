-- D8 review follow-up (#94 round 2):
-- * Move site_stay_is_free into private (not PostgREST-exposed) so anon cannot
--   oracle site occupancy via a public RPC. Grant USAGE on private + EXECUTE
--   only on this helper; leave other private.* EXECUTE revoked.
-- * Booking overlap uses literal status_id IN (1, 2) matching
--   bookings_no_overlap WHERE ((status_id = ANY (ARRAY[1, 2]))) — pending=1,
--   confirmed=2 from seed. Avoid STABLE _campy_booking_status_id() in the
--   predicate (not a plan-time constant for the partial GiST).

BEGIN;

CREATE SCHEMA IF NOT EXISTS private;

-- ---------------------------------------------------------------------------
-- private.site_stay_is_free (narrow DEFINER boolean)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.site_stay_is_free(
  p_site_id uuid,
  p_check_in date,
  p_check_out date
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    p_site_id IS NOT NULL
    AND p_check_in IS NOT NULL
    AND p_check_out IS NOT NULL
    AND p_check_out > p_check_in
    AND (p_check_out - p_check_in) <= public.booking_max_nights()
    AND EXISTS (
      SELECT 1
      FROM public.sites AS s
      JOIN public.campgrounds AS c ON c.id = s.campground_id
      WHERE s.id = p_site_id
        AND c.active
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.bookings AS b
      WHERE b.site_id = p_site_id
        -- Literals match bookings_no_overlap partial index / seed ids
        -- (pending=1, confirmed=2). Do not wrap in _campy_booking_status_id().
        AND b.status_id IN (1, 2)
        AND daterange(b.check_in, b.check_out, '[)')
            && daterange(p_check_in, p_check_out, '[)')
        AND (
          b.status_id = 2
          OR b.hold_expires_at IS NULL
          OR b.hold_expires_at > now()
        )
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.site_availability_blocks AS blk
      WHERE blk.site_id = p_site_id
        AND daterange(blk.starts_on, blk.ends_on, '[)')
            && daterange(p_check_in, p_check_out, '[)')
    );
$$;

COMMENT ON FUNCTION private.site_stay_is_free(uuid, date, date) IS
  'D8: true when site belongs to an active park and is free of live '
  'pending/confirmed bookings (expired holds ignored) and availability '
  'blocks for half-open [check_in, check_out). SECURITY DEFINER for '
  'bookings RLS / blocks grants; boolean only (no row leak). Not exposed '
  'via PostgREST (private schema). status_id IN (1, 2) matches '
  'bookings_no_overlap seed ids (pending/confirmed).';

REVOKE ALL ON FUNCTION private.site_stay_is_free(uuid, date, date) FROM PUBLIC;
-- INVOKER matching runs as the guest role; needs schema USAGE + EXECUTE.
GRANT USAGE ON SCHEMA private TO anon, authenticated;
GRANT EXECUTE ON FUNCTION private.site_stay_is_free(uuid, date, date)
  TO anon, authenticated, service_role;

-- Drop the public oracle; matching calls private instead.
DROP FUNCTION IF EXISTS public.site_stay_is_free(uuid, date, date);

-- ---------------------------------------------------------------------------
-- Matching: call private.site_stay_is_free
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.campground_matching_site_min_price(
  p_campground_id uuid,
  p_amps_filter smallint[],
  p_required_codes text[],
  p_driveway_filter text,
  p_min_rig numeric,
  p_stay_kind text,
  p_site_types text[] DEFAULT ARRAY[]::text[],
  p_max_price numeric DEFAULT NULL,
  p_check_in date DEFAULT NULL,
  p_check_out date DEFAULT NULL
)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT min(s.price_per_night_base)
  FROM public.sites AS s
  JOIN public.site_types AS st ON st.id = s.site_type_id
  WHERE s.campground_id = p_campground_id
    AND (
      cardinality(p_amps_filter) = 0
      OR (
        (0 = ANY (p_amps_filter) AND cardinality(s.electricity_amps) = 0)
        OR (
          s.electricity_amps
          && array_remove(p_amps_filter, 0::smallint)
        )
      )
    )
    AND (
      cardinality(p_required_codes) = 0
      OR (
        SELECT count(DISTINCT am.code)
        FROM public.site_amenities AS sa
        JOIN public.amenities AS am ON am.id = sa.amenity_id
        WHERE sa.site_id = s.id
          AND am.code = ANY (p_required_codes)
      ) = cardinality(p_required_codes)
    )
    AND (
      p_driveway_filter IS NULL
      OR s.driveway_type = p_driveway_filter
    )
    AND (
      p_min_rig IS NULL
      OR (
        s.max_rig_length IS NOT NULL
        AND s.max_rig_length >= p_min_rig
      )
    )
    AND (
      p_stay_kind IS NULL
      OR (
        p_stay_kind = 'lodging'
        AND st.is_lodging
      )
      OR (
        p_stay_kind = 'camping'
        AND NOT st.is_lodging
      )
    )
    AND (
      p_site_types IS NOT NULL
      AND (
        cardinality(p_site_types) = 0
        OR st.code = ANY (p_site_types)
      )
    )
    AND (
      p_max_price IS NULL
      OR s.price_per_night_base <= p_max_price
    )
    AND (
      p_check_in IS NULL
      OR p_check_out IS NULL
      OR (
        (p_check_out - p_check_in)
          >= GREATEST(coalesce(s.min_stay_nights, 1), 1)
        AND private.site_stay_is_free(s.id, p_check_in, p_check_out)
      )
    );
$$;

COMMENT ON FUNCTION public.campground_matching_site_min_price(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date
) IS
  'MIN(price_per_night_base) over sites matching guest filters + optional D8 '
  'availability via private.site_stay_is_free + min_stay_nights. SECURITY '
  'INVOKER (sites RLS). NULL p_site_types = fail closed. No SET search_path '
  'so the planner can inline attribute filters.';

CREATE OR REPLACE FUNCTION public.campground_has_matching_site(
  p_campground_id uuid,
  p_amps_filter smallint[],
  p_required_codes text[],
  p_driveway_filter text,
  p_min_rig numeric,
  p_stay_kind text,
  p_site_types text[] DEFAULT ARRAY[]::text[],
  p_max_price numeric DEFAULT NULL,
  p_check_in date DEFAULT NULL,
  p_check_out date DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT public.campground_matching_site_min_price(
    p_campground_id,
    p_amps_filter,
    p_required_codes,
    p_driveway_filter,
    p_min_rig,
    p_stay_kind,
    p_site_types,
    p_max_price,
    p_check_in,
    p_check_out
  ) IS NOT NULL;
$$;

COMMENT ON FUNCTION public.campground_has_matching_site(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date
) IS
  'True when campground_matching_site_min_price returns a price (D8 dates '
  'included). SECURITY INVOKER.';

COMMIT;

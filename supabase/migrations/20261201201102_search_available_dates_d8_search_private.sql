-- D8 review follow-up (#94 round 3):
-- * Move site_stay_is_free out of private into search_private so GRANT USAGE
--   for guest roles does not weaken the private schema lockdown
--   (REVOKE ALL ON SCHEMA private FROM anon/authenticated restored).
-- * Fail loudly if seed pending/confirmed ids are not 1/2 (literals must match
--   bookings_no_overlap partial predicate).

BEGIN;

-- Guard: literals below assume seed ids (pending=1, confirmed=2).
DO $guard$
BEGIN
  IF public._campy_booking_status_id('pending') IS DISTINCT FROM 1
     OR public._campy_booking_status_id('confirmed') IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION
      'search_private.site_stay_is_free assumes pending=1, confirmed=2 '
      '(match bookings_no_overlap); got pending=%, confirmed=%',
      public._campy_booking_status_id('pending'),
      public._campy_booking_status_id('confirmed');
  END IF;
END;
$guard$;

CREATE SCHEMA IF NOT EXISTS search_private;

COMMENT ON SCHEMA search_private IS
  'Guest search helpers (D8). USAGE for anon/authenticated; not PostgREST-exposed. '
  'Keep other internal helpers in private (no guest USAGE).';

ALTER DEFAULT PRIVILEGES IN SCHEMA search_private
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE OR REPLACE FUNCTION search_private.site_stay_is_free(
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
        -- Literals match bookings_no_overlap / seed pending=1 confirmed=2.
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

COMMENT ON FUNCTION search_private.site_stay_is_free(uuid, date, date) IS
  'D8: true when site belongs to an active park and is free of live '
  'pending/confirmed bookings (expired holds ignored) and availability '
  'blocks for half-open [check_in, check_out). SECURITY DEFINER; boolean '
  'only. Not PostgREST-exposed (search_private). status_id IN (1, 2) matches '
  'bookings_no_overlap seed ids — migration guards those ids.';

REVOKE ALL ON FUNCTION search_private.site_stay_is_free(uuid, date, date)
  FROM PUBLIC;
GRANT USAGE ON SCHEMA search_private TO anon, authenticated;
GRANT EXECUTE ON FUNCTION search_private.site_stay_is_free(uuid, date, date)
  TO anon, authenticated, service_role;

-- Leave private locked again (no guest USAGE).
DROP FUNCTION IF EXISTS private.site_stay_is_free(uuid, date, date);
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;

COMMENT ON SCHEMA private IS
  'Internal Campy helpers not exposed via PostgREST (no API grants). '
  'Guest search availability lives in search_private (D8), not here.';

-- Matching: call search_private.site_stay_is_free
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
        AND search_private.site_stay_is_free(s.id, p_check_in, p_check_out)
      )
    );
$$;

COMMENT ON FUNCTION public.campground_matching_site_min_price(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date
) IS
  'MIN(price_per_night_base) over sites matching guest filters + optional D8 '
  'availability via search_private.site_stay_is_free + min_stay_nights. '
  'SECURITY INVOKER (sites RLS). NULL p_site_types = fail closed. No SET '
  'search_path so the planner can inline attribute filters.';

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

COMMENT ON TABLE public.booking_statuses IS
  'Lookup: pending | confirmed | cancelled | refunded. bookings_no_overlap '
  'EXCLUDE (#80) bakes pending+confirmed ids at migration time — rebuild that '
  'constraint when adding statuses that should block dates. '
  'search_private.site_stay_is_free (D8) also hard-codes pending=1 / '
  'confirmed=2 for the same partial predicate; update that helper (and its '
  'migration guard) when those ids change. Pending holds expire via '
  'hold_expires_at + cancel_expired_booking_holds (#82).';

COMMIT;

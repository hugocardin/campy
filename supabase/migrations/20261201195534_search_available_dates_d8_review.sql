-- D8 review follow-up (#94):
-- * Restore campground_matching_site_min_price to SECURITY INVOKER (no anon
--   DEFINER bypass of sites RLS / inactive parks).
-- * Availability via public.site_stay_is_free SECURITY DEFINER helper that
--   requires an active campground, uses status_id for GiST-friendly booking
--   overlap, and ignores expired pending holds.
-- * Align date normalize with booking_max_nights() + earliest check-in
--   (UTC today − 1, same as create_booking); explicit dates_invalid.
-- * Dated search also requires stay nights >= site min_stay_nights.
-- SQL fail-closed for invalid/partial dates remains a defence for direct RPC
-- callers; the app omits invalid pairs from the URL (fail-open = no filter)
-- and surfaces validation in the UI.

BEGIN;

CREATE SCHEMA IF NOT EXISTS private;

-- ---------------------------------------------------------------------------
-- Shared max nights (keep in sync with lib/bookings/create.ts BOOKING_MAX_NIGHTS)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.booking_max_nights()
RETURNS integer
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT 90;
$$;

COMMENT ON FUNCTION public.booking_max_nights() IS
  'Max nights for one guest booking / dated search. Keep in sync with '
  'BOOKING_MAX_NIGHTS in lib/bookings/create.ts and create_booking.';

REVOKE ALL ON FUNCTION public.booking_max_nights() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.booking_max_nights()
  TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Narrow DEFINER: is this site free for [check_in, check_out)?
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.site_stay_is_free(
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
        AND b.status_id IN (
          public._campy_booking_status_id('pending'),
          public._campy_booking_status_id('confirmed')
        )
        AND daterange(b.check_in, b.check_out, '[)')
            && daterange(p_check_in, p_check_out, '[)')
        AND (
          b.status_id = public._campy_booking_status_id('confirmed')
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

COMMENT ON FUNCTION public.site_stay_is_free(uuid, date, date) IS
  'D8: true when site belongs to an active park and is free of live '
  'pending/confirmed bookings (expired holds ignored) and availability '
  'blocks for half-open [check_in, check_out). SECURITY DEFINER for '
  'bookings RLS / blocks grants; returns boolean only (no row leak). '
  'status_id predicate is GiST-friendly with bookings_no_overlap.';

REVOKE ALL ON FUNCTION public.site_stay_is_free(uuid, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.site_stay_is_free(uuid, date, date)
  TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Normalize: clearer invalid dates + earliest check-in + booking_max_nights
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.normalize_campground_site_filter_params(
  smallint[], boolean, boolean, text, numeric, text, text[], numeric, date, date
);

CREATE FUNCTION public.normalize_campground_site_filter_params(
  require_amps smallint[],
  require_water boolean,
  require_sewer boolean,
  require_driveway_type text,
  min_rig_length numeric,
  stay_kind text,
  require_site_types text[] DEFAULT NULL,
  max_price numeric DEFAULT NULL,
  check_in date DEFAULT NULL,
  check_out date DEFAULT NULL
)
RETURNS TABLE (
  amps_filter smallint[],
  required_codes text[],
  driveway_filter text,
  min_rig numeric,
  stay_kind_norm text,
  site_types_filter text[],
  max_price_norm numeric,
  check_in_norm date,
  check_out_norm date,
  has_site_filters boolean
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT
    n.amps_filter,
    n.required_codes,
    n.driveway_filter,
    n.min_rig,
    n.stay_kind_norm,
    n.site_types_filter,
    n.max_price_norm,
    n.check_in_norm,
    n.check_out_norm,
    (
      cardinality(n.amps_filter) > 0
      OR cardinality(n.required_codes) > 0
      OR n.driveway_filter IS NOT NULL
      OR n.min_rig IS NOT NULL
      OR n.stay_kind_norm IS NOT NULL
      OR n.site_types_filter IS NULL
      OR cardinality(n.site_types_filter) > 0
      OR n.max_price_norm IS NOT NULL
      OR n.dates_requested
    ) AS has_site_filters
  FROM (
    SELECT
      CASE
        WHEN require_amps IS NULL THEN ARRAY[]::smallint[]
        ELSE coalesce(
          (
            SELECT array_agg(DISTINCT v ORDER BY v)
            FROM unnest(require_amps) AS v
            WHERE v = 0
               OR v = ANY (public.electricity_amp_values())
          ),
          ARRAY[]::smallint[]
        )
      END AS amps_filter,
      array_remove(
        ARRAY[
          CASE WHEN coalesce(require_water, false) THEN 'WATER' END,
          CASE WHEN coalesce(require_sewer, false) THEN 'SEWER' END
        ],
        NULL
      ) AS required_codes,
      CASE
        WHEN require_driveway_type IS NULL THEN NULL
        WHEN upper(btrim(require_driveway_type)) IN ('PULL_THROUGH', 'BACK_IN')
          THEN upper(btrim(require_driveway_type))
        ELSE NULL
      END AS driveway_filter,
      CASE
        WHEN min_rig_length IS NULL THEN NULL
        WHEN min_rig_length > 0 THEN min_rig_length
        ELSE NULL
      END AS min_rig,
      CASE
        WHEN stay_kind IS NULL THEN NULL
        WHEN lower(btrim(stay_kind)) IN ('camping', 'lodging')
          THEN lower(btrim(stay_kind))
        ELSE NULL
      END AS stay_kind_norm,
      CASE
        WHEN require_site_types IS NULL THEN ARRAY[]::text[]
        WHEN cardinality(require_site_types) = 0 THEN ARRAY[]::text[]
        WHEN cardinality(require_site_types) > 16 THEN ARRAY[]::text[]
        ELSE (
          SELECT array_agg(DISTINCT upper(btrim(c)) ORDER BY upper(btrim(c)))
          FROM unnest(require_site_types) AS c
          WHERE EXISTS (
            SELECT 1
            FROM public.site_types AS st
            WHERE st.code = upper(btrim(c))
              AND st.guest_filterable
          )
        )
      END AS site_types_filter,
      CASE
        WHEN max_price IS NULL THEN NULL
        WHEN max_price > 0 AND max_price <= 100000 THEN max_price
        ELSE NULL
      END AS max_price_norm,
      -- Defence for direct RPC callers: invalid/partial → sentinel fail-closed.
      -- App omits invalid pairs from the URL (no filter) + shows UI validation.
      CASE
        WHEN check_in IS NULL AND check_out IS NULL THEN NULL
        WHEN d.dates_invalid THEN DATE '2000-01-01'
        ELSE check_in
      END AS check_in_norm,
      CASE
        WHEN check_in IS NULL AND check_out IS NULL THEN NULL
        WHEN d.dates_invalid THEN DATE '2000-01-01'
        ELSE check_out
      END AS check_out_norm,
      (check_in IS NOT NULL OR check_out IS NOT NULL) AS dates_requested
    FROM (
      SELECT
        (check_in IS NOT NULL OR check_out IS NOT NULL)
        AND (
          check_in IS NULL
          OR check_out IS NULL
          OR check_out <= check_in
          OR (check_out - check_in) > public.booking_max_nights()
          OR check_in < ((timezone('utc', now()))::date - 1)
        ) AS dates_invalid
    ) AS d
  ) AS n;
$$;

COMMENT ON FUNCTION public.normalize_campground_site_filter_params(
  smallint[], boolean, boolean, text, numeric, text, text[], numeric, date, date
) IS
  'Normalize guest site filters (#24/#27/#40/#67/#78/#D8). Optional check_in/'
  'check_out (half-open). Invalid/partial/too-long/past → fail-closed sentinel '
  '(direct RPC defence). App omits invalid pairs from URL. Max nights via '
  'booking_max_nights(); earliest check-in = UTC today − 1 (create_booking).';

REVOKE ALL ON FUNCTION public.normalize_campground_site_filter_params(
  smallint[], boolean, boolean, text, numeric, text, text[], numeric, date, date
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.normalize_campground_site_filter_params(
  smallint[], boolean, boolean, text, numeric, text, text[], numeric, date, date
) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Matching: INVOKER again; call site_stay_is_free + min_stay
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
        AND public.site_stay_is_free(s.id, p_check_in, p_check_out)
      )
    );
$$;

COMMENT ON FUNCTION public.campground_matching_site_min_price(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date
) IS
  'MIN(price_per_night_base) over sites matching guest filters + optional D8 '
  'availability via site_stay_is_free + min_stay_nights. SECURITY INVOKER '
  '(sites RLS). NULL p_site_types = fail closed. No SET search_path so the '
  'planner can inline attribute filters.';

-- has_matching wrapper unchanged signature; recreate body for comment sync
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
  'True when campground_matching_site_min_price is non-NULL (D8 dates optional).';

COMMIT;

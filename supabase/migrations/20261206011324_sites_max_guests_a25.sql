-- A25: guest capacity filter (ex-#24 §2 leftover).
-- sites.max_guests (1..guest_count_max); URL/RPC guests filters matching sites
-- by capacity and create_booking rejects over capacity. Omitted guests → no
-- capacity filter (same as A23 per-person pricing when guests unset).

BEGIN;

-- ---------------------------------------------------------------------------
-- Column + demo backfill
-- ---------------------------------------------------------------------------

ALTER TABLE public.sites
  ADD COLUMN IF NOT EXISTS max_guests smallint;

COMMENT ON COLUMN public.sites.max_guests IS
  'Max party size for this site (A25). Range guest_count_min()..guest_count_max(). '
  'Search/book guests filter and create_booking over_capacity use this column.';

-- Default for existing + new rows before NOT NULL.
UPDATE public.sites
SET max_guests = 6
WHERE max_guests IS NULL;

-- Demo variance (name-matched) so the live demo can exercise guests=.
-- Canonical local copy lives in supabase/seed.sql; do not add new named
-- demo UPDATEs here in follow-ups — prefer seed / one-off probe scripts.
UPDATE public.sites AS s
SET max_guests = v.max_guests,
    updated_at = now()
FROM (
  VALUES
    ('Alice Lake Provincial Park', 'AL-1', 6),
    ('Alice Lake Provincial Park', 'AL-12', 6),
    ('Emerald Lake Campground', 'E-2', 4),
    ('Emerald Lake Campground', 'Lac3', 8),
    ('Gold Creek Campground – Golden Ears', 'A1', 6),
    ('Gold Creek Campground – Golden Ears', 'A2', 2),
    ('Gold Creek Campground – Golden Ears', 'A3', 4),
    ('Green Point Campground – Pacific Rim', 'GP-21', 6),
    ('Green Point Campground – Pacific Rim', 'GP-8', 5),
    ('Moraine Lake Rockpile Campground', 'B1', 4),
    ('SMOKE-Test Campground', 'SMOKE-S1', 6)
) AS v(park, site, max_guests)
JOIN public.campgrounds AS c ON c.name = v.park
WHERE s.campground_id = c.id
  AND s.name = v.site;

ALTER TABLE public.sites
  ALTER COLUMN max_guests SET DEFAULT 6;

ALTER TABLE public.sites
  ALTER COLUMN max_guests SET NOT NULL;

-- Literals 1..20 (aligned with guest_count_min/max + lib/guest-count.ts).
-- Prefer literals so lowering guest_count_max() later does not strand rows.
-- Review follow-up may re-assert this CHECK if history still used functions.
ALTER TABLE public.sites
  DROP CONSTRAINT IF EXISTS sites_max_guests_range;

ALTER TABLE public.sites
  ADD CONSTRAINT sites_max_guests_range
  CHECK (max_guests BETWEEN 1 AND 20);

COMMENT ON CONSTRAINT sites_max_guests_range ON public.sites IS
  'A25: 1..20 literals — keep in sync with guest_count_min/max() and '
  'lib/guest-count.ts. Changing the bound needs a data migration + re-CHECK.';

-- ---------------------------------------------------------------------------
-- Normalize: guests is now a matching filter (capacity) → has_site_filters
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.normalize_campground_site_filter_params(
  require_amps smallint[],
  require_water boolean,
  require_sewer boolean,
  require_driveway_type text,
  min_rig_length numeric,
  stay_kind text,
  require_site_types text[] DEFAULT NULL::text[],
  max_price numeric DEFAULT NULL::numeric,
  check_in date DEFAULT NULL::date,
  check_out date DEFAULT NULL::date,
  guest_count integer DEFAULT NULL
)
RETURNS TABLE(
  amps_filter smallint[],
  required_codes text[],
  driveway_filter text,
  min_rig numeric,
  stay_kind_norm text,
  site_types_filter text[],
  max_price_norm numeric,
  check_in_norm date,
  check_out_norm date,
  guest_count_norm integer,
  has_site_filters boolean
)
LANGUAGE sql
STABLE
SET search_path TO ''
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
    n.guest_count_norm,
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
      OR n.guest_count_norm IS NOT NULL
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
      CASE
        WHEN guest_count IS NULL THEN NULL
        WHEN guest_count >= public.guest_count_min()
          AND guest_count <= public.guest_count_max()
          THEN guest_count
        ELSE NULL
      END AS guest_count_norm,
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
  smallint[], boolean, boolean, text, numeric, text, text[], numeric, date, date, integer
) IS
  'Normalize guest site filters. guest_count (guest_count_min..max) sets '
  'has_site_filters for capacity matching (A25); also used for per-person pricing.';

-- ---------------------------------------------------------------------------
-- Matching: when p_guests set, require sites.max_guests >= p_guests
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
  p_check_out date DEFAULT NULL,
  p_guests integer DEFAULT NULL
)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT min(priced.effective)
  FROM (
    SELECT
      public.site_effective_nightly_price(
        s.price_per_night_base,
        s.pricing_rules,
        p_check_in,
        p_check_out,
        p_guests
      ) AS effective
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
        p_guests IS NULL
        OR s.max_guests >= p_guests
      )
      AND (
        p_check_in IS NULL
        OR p_check_out IS NULL
        OR (
          (p_check_out - p_check_in)
            >= GREATEST(coalesce(s.min_stay_nights, 1), 1)
          AND search_private.site_stay_is_free(s.id, p_check_in, p_check_out)
        )
      )
  ) AS priced
  WHERE priced.effective IS NOT NULL
    AND (
      p_max_price IS NULL
      OR priced.effective <= p_max_price
    );
$$;

COMMENT ON FUNCTION public.campground_matching_site_min_price(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date, integer
) IS
  'MIN effective nightly over matching sites. Attribute/availability/capacity '
  'filters first, then price. When p_guests set: max_guests >= p_guests (A25). '
  'Dated: weekend/season/per-person avg; undated: base (+ per-person when '
  'p_guests set). SECURITY INVOKER.';

-- ---------------------------------------------------------------------------
-- create_booking: reject guest counts above sites.max_guests
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_booking(
  p_site_id uuid,
  p_check_in date,
  p_check_out date,
  p_user_id uuid DEFAULT NULL::uuid,
  p_guests integer DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  user_id uuid,
  site_id uuid,
  check_in date,
  check_out date,
  nights integer,
  total_price numeric,
  status_id integer,
  status_name text,
  hold_expires_at timestamptz,
  pending_since timestamptz,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_jwt uuid;
  v_user uuid;
  v_pending integer;
  v_cancelled integer;
  v_price_per_night numeric(10, 2);
  v_pricing_rules jsonb;
  v_min_stay integer;
  v_max_guests integer;
  v_nights integer;
  v_total numeric(10, 2);
  v_commission numeric(8, 2);
  v_commission_type text;
  v_commission_value numeric(8, 2);
  v_campground_active boolean;
  v_row public.bookings%ROWTYPE;
  v_earliest date;
  v_guests integer;
BEGIN
  IF NOT public._campy_write_caller_allowed() THEN
    RAISE EXCEPTION 'create_booking: caller not allowed'
      USING ERRCODE = '42501';
  END IF;

  v_jwt := (SELECT auth.uid());
  IF v_jwt IS NOT NULL THEN
    IF p_user_id IS NOT NULL AND p_user_id IS DISTINCT FROM v_jwt THEN
      RAISE EXCEPTION 'create_booking: p_user_id must match auth.uid()'
        USING ERRCODE = '42501';
    END IF;
    v_user := v_jwt;
  ELSE
    IF p_user_id IS NULL THEN
      RAISE EXCEPTION 'create_booking: p_user_id required for trusted writers'
        USING ERRCODE = '22023',
              DETAIL = 'missing_user';
    END IF;
    v_user := p_user_id;
  END IF;

  IF NOT public._campy_profile_is_live(v_user) THEN
    RAISE EXCEPTION 'create_booking: guest profile soft-deleted'
      USING ERRCODE = 'U0001';
  END IF;

  IF p_site_id IS NULL
     OR p_check_in IS NULL
     OR p_check_out IS NULL
     OR p_check_out <= p_check_in THEN
    RAISE EXCEPTION 'create_booking: invalid site or dates'
      USING ERRCODE = '22023',
            DETAIL = 'invalid_dates';
  END IF;

  v_earliest := (timezone('utc', now()))::date - 1;
  IF p_check_in < v_earliest THEN
    RAISE EXCEPTION 'create_booking: check_in in the past'
      USING ERRCODE = '22023',
            DETAIL = 'in_past';
  END IF;

  v_nights := (p_check_out - p_check_in);
  IF v_nights < 1 THEN
    RAISE EXCEPTION 'create_booking: nights out of range'
      USING ERRCODE = '22023',
            DETAIL = 'range';
  END IF;
  IF v_nights > 90 THEN
    RAISE EXCEPTION 'create_booking: nights out of range'
      USING ERRCODE = '22023',
            DETAIL = 'too_long';
  END IF;

  IF p_guests IS NOT NULL
     AND p_guests >= public.guest_count_min()
     AND p_guests <= public.guest_count_max() THEN
    v_guests := p_guests;
  ELSE
    v_guests := NULL;
  END IF;

  PERFORM public._campy_lock_site_availability(p_site_id);

  v_pending := public._campy_booking_status_id('pending');
  v_cancelled := public._campy_booking_status_id('cancelled');
  IF v_pending IS NULL OR v_cancelled IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing pending/cancelled'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.bookings AS b
  SET
    status_id = v_cancelled,
    hold_expires_at = NULL,
    updated_at = clock_timestamp()
  WHERE b.site_id = p_site_id
    AND b.status_id = v_pending
    AND b.hold_expires_at IS NOT NULL
    AND b.hold_expires_at <= clock_timestamp()
    AND daterange(b.check_in, b.check_out, '[)')
        && daterange(p_check_in, p_check_out, '[)');

  IF public.site_dates_blocked(p_site_id, p_check_in, p_check_out) THEN
    RAISE EXCEPTION
      'create_booking: dates blocked (site_dates_blocked)'
      USING ERRCODE = 'U0004',
            HINT = 'Choose dates that are not owner-blocked.';
  END IF;

  SELECT
    s.price_per_night_base,
    s.pricing_rules,
    s.min_stay_nights,
    s.max_guests,
    c.active,
    ct.name,
    c.commission_value
  INTO
    v_price_per_night,
    v_pricing_rules,
    v_min_stay,
    v_max_guests,
    v_campground_active,
    v_commission_type,
    v_commission_value
  FROM public.sites AS s
  JOIN public.campgrounds AS c ON c.id = s.campground_id
  LEFT JOIN public.commission_types AS ct ON ct.id = c.commission_type_id
  WHERE s.id = p_site_id;

  IF NOT FOUND OR v_campground_active IS NOT TRUE THEN
    RAISE EXCEPTION 'create_booking: site not found or inactive park'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_price_per_night IS NULL OR v_price_per_night < 0 THEN
    RAISE EXCEPTION 'create_booking: site price missing'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_min_stay IS NULL OR v_nights < GREATEST(v_min_stay, 1) THEN
    RAISE EXCEPTION 'create_booking: below min stay'
      USING ERRCODE = '22023',
            DETAIL = 'below_min_stay';
  END IF;

  -- Booking: usable per-person rules require an explicit party size (#97).
  IF public.site_pricing_rules_has_per_person(
       coalesce(v_pricing_rules, '{}'::jsonb)
     )
     AND v_guests IS NULL THEN
    RAISE EXCEPTION 'create_booking: guests required for per-person pricing'
      USING ERRCODE = '22023',
            DETAIL = 'guests_required';
  END IF;

  -- Capacity: when guests provided, must fit sites.max_guests (A25).
  IF v_guests IS NOT NULL
     AND (
       v_max_guests IS NULL
       OR v_guests > v_max_guests
     ) THEN
    RAISE EXCEPTION 'create_booking: exceeds site max guests'
      USING ERRCODE = '22023',
            DETAIL = 'over_capacity';
  END IF;

  v_total := public.site_stay_total_price(
    v_price_per_night,
    coalesce(v_pricing_rules, '{}'::jsonb),
    p_check_in,
    p_check_out,
    v_guests
  );
  IF v_total IS NULL THEN
    RAISE EXCEPTION 'create_booking: could not price stay'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_commission_type = 'percent' THEN
    v_commission := LEAST(
      round(v_total * COALESCE(v_commission_value, 0) / 100.0, 2),
      999999.99
    );
  ELSIF v_commission_type = 'fixed' THEN
    v_commission := LEAST(COALESCE(v_commission_value, 0), v_total, 999999.99);
  ELSE
    v_commission := 0;
  END IF;

  INSERT INTO public.bookings AS b (
    user_id,
    site_id,
    check_in,
    check_out,
    total_price,
    status_id,
    commission_amount,
    guest_count
  )
  VALUES (
    v_user,
    p_site_id,
    p_check_in,
    p_check_out,
    v_total,
    v_pending,
    v_commission,
    v_guests
  )
  RETURNING b.* INTO v_row;

  RETURN QUERY
  SELECT
    v_row.id,
    v_row.user_id,
    v_row.site_id,
    v_row.check_in,
    v_row.check_out,
    v_row.nights,
    v_row.total_price,
    v_row.status_id,
    'pending'::text,
    v_row.hold_expires_at,
    v_row.pending_since,
    v_row.created_at,
    v_row.updated_at;
END;
$$;

COMMENT ON FUNCTION public.create_booking(uuid, date, date, uuid, integer) IS
  'D5/A23/A25: pending hold. total_price = site_stay_total_price; persists '
  'guest_count; requires p_guests when pricing_rules have usable per-person; '
  'rejects when p_guests > sites.max_guests (DETAIL over_capacity).';

COMMIT;

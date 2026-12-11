-- E3: park occupancy analytics stub — raw site-night aggregates for park ops.
-- Gated by can_manage_campground (owner = owned parks; admin/platform_admin = any).
-- Half-open [p_from, p_to) matches bookings / availability blocks.
-- Idempotent.

BEGIN;

-- ---------------------------------------------------------------------------
-- Park-level summary (one row)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.campground_occupancy_summary(
  p_campground_id uuid,
  p_from date,
  p_to date
)
RETURNS TABLE (
  campground_id uuid,
  range_from date,
  range_to date,
  currency text,
  site_count integer,
  night_count integer,
  capacity_site_nights integer,
  booked_site_nights integer,
  pending_site_nights integer,
  blocked_site_nights integer,
  occupancy_rate numeric,
  revenue_confirmed numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_currency text;
  v_site_count integer;
  v_nights integer;
  v_confirmed_id integer;
  v_pending_id integer;
  v_booked integer;
  v_pending integer;
  v_blocked integer;
  v_revenue numeric;
BEGIN
  IF NOT public.can_manage_campground(p_campground_id) THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from THEN
    RAISE EXCEPTION 'invalid occupancy range'
      USING ERRCODE = '22023';
  END IF;

  v_nights := p_to - p_from;
  IF v_nights > 366 THEN
    RAISE EXCEPTION 'occupancy range too long'
      USING ERRCODE = '22023';
  END IF;

  SELECT c.currency
  INTO v_currency
  FROM public.campgrounds AS c
  WHERE c.id = p_campground_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'campground not found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT COUNT(*)::integer
  INTO v_site_count
  FROM public.sites AS s
  WHERE s.campground_id = p_campground_id;

  SELECT bs.id INTO v_confirmed_id
  FROM public.booking_statuses AS bs
  WHERE bs.name = 'confirmed';

  SELECT bs.id INTO v_pending_id
  FROM public.booking_statuses AS bs
  WHERE bs.name = 'pending';

  IF v_confirmed_id IS NULL OR v_pending_id IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing confirmed/pending'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(SUM(
    GREATEST(
      0,
      LEAST(b.check_out, p_to) - GREATEST(b.check_in, p_from)
    )
  ), 0)::integer
  INTO v_booked
  FROM public.bookings AS b
  INNER JOIN public.sites AS s ON s.id = b.site_id
  WHERE s.campground_id = p_campground_id
    AND b.status_id = v_confirmed_id
    AND b.check_in < p_to
    AND b.check_out > p_from;

  SELECT COALESCE(SUM(
    GREATEST(
      0,
      LEAST(b.check_out, p_to) - GREATEST(b.check_in, p_from)
    )
  ), 0)::integer
  INTO v_pending
  FROM public.bookings AS b
  INNER JOIN public.sites AS s ON s.id = b.site_id
  WHERE s.campground_id = p_campground_id
    AND b.status_id = v_pending_id
    AND b.check_in < p_to
    AND b.check_out > p_from;

  SELECT COALESCE(SUM(
    GREATEST(
      0,
      LEAST(bl.ends_on, p_to) - GREATEST(bl.starts_on, p_from)
    )
  ), 0)::integer
  INTO v_blocked
  FROM public.site_availability_blocks AS bl
  INNER JOIN public.sites AS s ON s.id = bl.site_id
  WHERE s.campground_id = p_campground_id
    AND bl.starts_on < p_to
    AND bl.ends_on > p_from;

  -- Pro-rate confirmed total_price by overlapping nights / stay nights.
  SELECT COALESCE(SUM(
    CASE
      WHEN (b.check_out - b.check_in) <= 0 THEN 0
      ELSE b.total_price
        * (
          GREATEST(
            0,
            LEAST(b.check_out, p_to) - GREATEST(b.check_in, p_from)
          )::numeric
          / (b.check_out - b.check_in)::numeric
        )
    END
  ), 0)
  INTO v_revenue
  FROM public.bookings AS b
  INNER JOIN public.sites AS s ON s.id = b.site_id
  WHERE s.campground_id = p_campground_id
    AND b.status_id = v_confirmed_id
    AND b.check_in < p_to
    AND b.check_out > p_from;

  RETURN QUERY
  SELECT
    p_campground_id,
    p_from,
    p_to,
    v_currency,
    v_site_count,
    v_nights,
    (v_site_count * v_nights)::integer,
    v_booked,
    v_pending,
    v_blocked,
    CASE
      WHEN v_site_count * v_nights = 0 THEN NULL
      ELSE ROUND(
        (v_booked::numeric / (v_site_count * v_nights)::numeric),
        4
      )
    END,
    ROUND(v_revenue, 2);
END;
$$;

REVOKE ALL ON FUNCTION public.campground_occupancy_summary(uuid, date, date)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.campground_occupancy_summary(uuid, date, date)
  FROM anon;
GRANT EXECUTE ON FUNCTION public.campground_occupancy_summary(uuid, date, date)
  TO authenticated;

COMMENT ON FUNCTION public.campground_occupancy_summary(uuid, date, date) IS
  'E3 occupancy stub: park site-night totals for half-open [p_from, p_to). '
  'Requires can_manage_campground. occupancy_rate = booked/capacity; '
  'revenue_confirmed is pro-rated by overlapping nights. Cap 366 nights.';

-- ---------------------------------------------------------------------------
-- Per-site breakdown (raw table readout)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.campground_occupancy_by_site(
  p_campground_id uuid,
  p_from date,
  p_to date
)
RETURNS TABLE (
  site_id uuid,
  site_name text,
  night_count integer,
  booked_site_nights integer,
  pending_site_nights integer,
  blocked_site_nights integer,
  occupancy_rate numeric,
  revenue_confirmed numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_nights integer;
  v_confirmed_id integer;
  v_pending_id integer;
BEGIN
  IF NOT public.can_manage_campground(p_campground_id) THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from THEN
    RAISE EXCEPTION 'invalid occupancy range'
      USING ERRCODE = '22023';
  END IF;

  v_nights := p_to - p_from;
  IF v_nights > 366 THEN
    RAISE EXCEPTION 'occupancy range too long'
      USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.campgrounds AS c WHERE c.id = p_campground_id
  ) THEN
    RAISE EXCEPTION 'campground not found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT bs.id INTO v_confirmed_id
  FROM public.booking_statuses AS bs
  WHERE bs.name = 'confirmed';

  SELECT bs.id INTO v_pending_id
  FROM public.booking_statuses AS bs
  WHERE bs.name = 'pending';

  IF v_confirmed_id IS NULL OR v_pending_id IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing confirmed/pending'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN QUERY
  SELECT
    s.id,
    s.name,
    v_nights,
    COALESCE(bk.booked, 0)::integer,
    COALESCE(bk.pending, 0)::integer,
    COALESCE(bl.blocked, 0)::integer,
    CASE
      WHEN v_nights = 0 THEN NULL
      ELSE ROUND(COALESCE(bk.booked, 0)::numeric / v_nights::numeric, 4)
    END,
    ROUND(COALESCE(bk.revenue, 0), 2)
  FROM public.sites AS s
  LEFT JOIN LATERAL (
    SELECT
      COALESCE(SUM(
        CASE
          WHEN b.status_id = v_confirmed_id THEN
            GREATEST(
              0,
              LEAST(b.check_out, p_to) - GREATEST(b.check_in, p_from)
            )
          ELSE 0
        END
      ), 0) AS booked,
      COALESCE(SUM(
        CASE
          WHEN b.status_id = v_pending_id THEN
            GREATEST(
              0,
              LEAST(b.check_out, p_to) - GREATEST(b.check_in, p_from)
            )
          ELSE 0
        END
      ), 0) AS pending,
      COALESCE(SUM(
        CASE
          WHEN b.status_id = v_confirmed_id
            AND (b.check_out - b.check_in) > 0 THEN
            b.total_price
              * (
                GREATEST(
                  0,
                  LEAST(b.check_out, p_to) - GREATEST(b.check_in, p_from)
                )::numeric
                / (b.check_out - b.check_in)::numeric
              )
          ELSE 0
        END
      ), 0) AS revenue
    FROM public.bookings AS b
    WHERE b.site_id = s.id
      AND b.status_id IN (v_confirmed_id, v_pending_id)
      AND b.check_in < p_to
      AND b.check_out > p_from
  ) AS bk ON TRUE
  LEFT JOIN LATERAL (
    SELECT COALESCE(SUM(
      GREATEST(
        0,
        LEAST(x.ends_on, p_to) - GREATEST(x.starts_on, p_from)
      )
    ), 0) AS blocked
    FROM public.site_availability_blocks AS x
    WHERE x.site_id = s.id
      AND x.starts_on < p_to
      AND x.ends_on > p_from
  ) AS bl ON TRUE
  WHERE s.campground_id = p_campground_id
  ORDER BY s.name ASC, s.id ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.campground_occupancy_by_site(uuid, date, date)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.campground_occupancy_by_site(uuid, date, date)
  FROM anon;
GRANT EXECUTE ON FUNCTION public.campground_occupancy_by_site(uuid, date, date)
  TO authenticated;

COMMENT ON FUNCTION public.campground_occupancy_by_site(uuid, date, date) IS
  'E3 occupancy stub: per-site site-night breakdown for half-open [p_from, p_to). '
  'Requires can_manage_campground. Cap 366 nights.';

COMMIT;

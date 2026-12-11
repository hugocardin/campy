-- E3/#143: occupancy capacity by site lifetime + per-night revenue attribution.
-- 1) Capacity nights = nights in [p_from, p_to) on/after sites.created_at (UTC date).
--    Removed sites: hard-delete only today (bookings/blocks CASCADE) — surviving
--    sites only; deleted history is gone until soft-delete exists.
-- 2) Confirmed revenue: attribute overlapping nights via site_stay_total_price /
--    site_price_for_night, scaled to bookings.total_price. Today total_price is
--    lodging only (base + weekend/season + per-person); no taxes/fees yet (F5).
-- Idempotent. Replaces campground_occupancy_by_site only (summary RPC already dropped).

BEGIN;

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
  v_window_nights integer;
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

  v_window_nights := p_to - p_from;
  IF v_window_nights > 366 THEN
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
    cap.capacity_nights,
    COALESCE(bk.booked, 0)::integer,
    COALESCE(bk.pending, 0)::integer,
    COALESCE(bl.blocked, 0)::integer,
    CASE
      WHEN cap.capacity_nights = 0 THEN NULL
      ELSE ROUND(
        COALESCE(bk.booked, 0)::numeric / cap.capacity_nights::numeric,
        4
      )
    END,
    ROUND(COALESCE(bk.revenue, 0), 2)
  FROM public.sites AS s
  CROSS JOIN LATERAL (
    SELECT GREATEST(
      0,
      p_to - GREATEST(
        p_from,
        (s.created_at AT TIME ZONE 'UTC')::date
      )
    )::integer AS capacity_nights
  ) AS cap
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
          WHEN b.status_id = v_pending_id
            AND (b.hold_expires_at IS NULL OR b.hold_expires_at > now())
          THEN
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
            (
              SELECT
                CASE
                  WHEN priced.stay_total IS NULL OR priced.stay_total <= 0 THEN
                    -- Fallback when helpers cannot price the stay (should be rare;
                    -- create_booking caps stays at booking_max_nights()).
                    b.total_price
                      * (
                        GREATEST(
                          0,
                          LEAST(b.check_out, p_to)
                            - GREATEST(b.check_in, p_from)
                        )::numeric
                        / (b.check_out - b.check_in)::numeric
                      )
                  ELSE
                    b.total_price
                      * (COALESCE(priced.overlap_priced, 0) / priced.stay_total)
                END
              FROM (
                SELECT
                  public.site_stay_total_price(
                    s.price_per_night_base,
                    s.pricing_rules,
                    b.check_in,
                    b.check_out,
                    b.guest_count::integer
                  ) AS stay_total,
                  public.site_stay_total_price(
                    s.price_per_night_base,
                    s.pricing_rules,
                    GREATEST(b.check_in, p_from),
                    LEAST(b.check_out, p_to),
                    b.guest_count::integer
                  ) AS overlap_priced
              ) AS priced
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

COMMENT ON FUNCTION public.campground_occupancy_by_site(uuid, date, date) IS
  'E3 occupancy: per-site site-night breakdown for half-open [p_from, p_to). '
  'night_count = capacity nights on/after sites.created_at (UTC date); hard-deleted '
  'sites are omitted (CASCADE drops their bookings/blocks). '
  'Confirmed revenue attributes overlapping nights via site_stay_total_price '
  '(weekend/season/per-person), scaled to bookings.total_price (lodging only today; '
  'no taxes/fees until Stripe Tax). Pending = live holds only. '
  'Requires can_manage_campground. Cap 366 nights.';

COMMIT;

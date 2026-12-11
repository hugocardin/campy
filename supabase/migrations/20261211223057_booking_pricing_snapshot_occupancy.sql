-- E3/#143: booking-time pricing snapshot for occupancy edge revenue.
-- Persist create_booking inputs (base + pricing_rules); guest_count already on row.
-- Occupancy weights edge-straddling confirmed stays via snapshot when present,
-- else falls back to current site base/rules (pre-snapshot rows).
-- Idempotent. Does not amend prior occupancy migrations.

BEGIN;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS price_base_snapshot numeric(10, 2);

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS pricing_rules_snapshot jsonb;

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_pricing_snapshot_pair;

ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_pricing_snapshot_pair
  CHECK (
    (
      price_base_snapshot IS NULL
      AND pricing_rules_snapshot IS NULL
    )
    OR (
      price_base_snapshot IS NOT NULL
      AND price_base_snapshot >= 0
      AND pricing_rules_snapshot IS NOT NULL
      AND jsonb_typeof(pricing_rules_snapshot) = 'object'
    )
  );

COMMENT ON COLUMN public.bookings.price_base_snapshot IS
  'Site price_per_night_base at create_booking (#143). With pricing_rules_snapshot '
  '+ guest_count feeds site_stay_total_price for occupancy edge attribution. '
  'NULL on pre-snapshot bookings (occupancy falls back to current site).';

COMMENT ON COLUMN public.bookings.pricing_rules_snapshot IS
  'Site pricing_rules object at create_booking (#143). Paired with '
  'price_base_snapshot; must be a JSON object when set. Server-owned '
  '(not in authenticated SELECT grant).';

COMMENT ON CONSTRAINT bookings_pricing_snapshot_pair ON public.bookings IS
  'Both snapshot columns NULL (legacy) or both set with rules object + base >= 0.';

-- Snapshot columns stay off the authenticated SELECT allow-list (like commission).
-- Re-assert guest grant so column-level grants stay explicit after ALTER.
GRANT SELECT (
  id,
  user_id,
  site_id,
  check_in,
  check_out,
  nights,
  total_price,
  status_id,
  hold_expires_at,
  pending_since,
  guest_count,
  created_at,
  updated_at
) ON TABLE public.bookings TO authenticated;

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

  -- Explicit party size must be in range. Do not coerce out-of-range to NULL
  -- (that would skip capacity). Omitted (NULL) → no capacity filter on book
  -- (MVP parity with search A23/A25: omitted guests → no capacity filter).
  IF p_guests IS NULL THEN
    v_guests := NULL;
  ELSIF p_guests >= public.guest_count_min()
     AND p_guests <= public.guest_count_max() THEN
    v_guests := p_guests;
  ELSE
    RAISE EXCEPTION 'create_booking: invalid guest count'
      USING ERRCODE = '22023',
            DETAIL = 'invalid_guests';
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

  IF public.site_pricing_rules_has_per_person(
       coalesce(v_pricing_rules, '{}'::jsonb)
     )
     AND v_guests IS NULL THEN
    RAISE EXCEPTION 'create_booking: guests required for per-person pricing'
      USING ERRCODE = '22023',
            DETAIL = 'guests_required';
  END IF;

  -- Capacity only when guests provided (omit → no filter; MVP / search parity).
  IF v_guests IS NOT NULL AND v_guests > v_max_guests THEN
    RAISE EXCEPTION 'create_booking: exceeds site max guests'
      USING ERRCODE = '22023',
            DETAIL = 'over_capacity',
            HINT = v_max_guests::text;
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
    guest_count,
    price_base_snapshot,
    pricing_rules_snapshot
  )
  VALUES (
    v_user,
    p_site_id,
    p_check_in,
    p_check_out,
    v_total,
    v_pending,
    v_commission,
    v_guests,
    v_price_per_night,
    coalesce(v_pricing_rules, '{}'::jsonb)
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
  'D5/A23/A25/#143: pending hold. Persists price_base_snapshot + '
  'pricing_rules_snapshot (create-time site inputs for occupancy). '
  'Out-of-range p_guests → DETAIL invalid_guests. Over capacity → DETAIL '
  'over_capacity, HINT = live max_guests. NULL p_guests skips capacity '
  '(MVP: same as search omit guests). Requires p_guests when pricing_rules '
  'have usable per-person.';

-- Occupancy: edge attribution prefers booking snapshot, else current site.
CREATE OR REPLACE FUNCTION public.campground_occupancy_by_site(
  p_campground_id uuid,
  p_from date,
  p_to date
)
RETURNS TABLE (
  site_id uuid,
  site_name text,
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
    -- Capacity from (created_at UTC date − 1): create_booking allows check-in
    -- as early as UTC today − 1, so a site created late UTC can still sell the
    -- prior calendar night. Align capacity with that grace day.
    SELECT GREATEST(
      0,
      p_to - GREATEST(
        p_from,
        (s.created_at AT TIME ZONE 'UTC')::date - 1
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
            CASE
              -- Fully inside the range: whole booking total (no pricing work).
              WHEN b.check_in >= p_from AND b.check_out <= p_to THEN
                b.total_price
              ELSE
                (
                  SELECT
                    CASE
                      WHEN priced.stay_total IS NULL OR priced.stay_total <= 0 THEN
                        -- Fallback when helpers cannot price the stay (should be
                        -- rare; create_booking caps stays at booking_max_nights()).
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
                    -- Prefer booking-time snapshot (base + rules + guest_count);
                    -- legacy rows without snapshot use current site base/rules.
                    SELECT
                      public.site_stay_total_price(
                        COALESCE(b.price_base_snapshot, s.price_per_night_base),
                        COALESCE(
                          b.pricing_rules_snapshot,
                          s.pricing_rules,
                          '{}'::jsonb
                        ),
                        b.check_in,
                        b.check_out,
                        b.guest_count::integer
                      ) AS stay_total,
                      public.site_stay_total_price(
                        COALESCE(b.price_base_snapshot, s.price_per_night_base),
                        COALESCE(
                          b.pricing_rules_snapshot,
                          s.pricing_rules,
                          '{}'::jsonb
                        ),
                        GREATEST(b.check_in, p_from),
                        LEAST(b.check_out, p_to),
                        b.guest_count::integer
                      ) AS overlap_priced
                  ) AS priced
                )
            END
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
  'E3 occupancy: per-site breakdown for half-open [p_from, p_to). '
  'capacity_site_nights = nights on/after (sites.created_at UTC date − 1), matching '
  'create_booking earliest check-in grace. Hard-deleted sites omitted (CASCADE). '
  'Confirmed revenue: fully-inside stays = total_price; edge stays attributed via '
  'booking price_base_snapshot + pricing_rules_snapshot (+ guest_count) when set, '
  'else current site base/rules; scaled to total_price (lodging only; no taxes/fees '
  'yet). Pending = live holds. Requires can_manage_campground. Cap 366.';

COMMIT;

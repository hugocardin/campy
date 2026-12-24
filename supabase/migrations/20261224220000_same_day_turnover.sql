-- Campground setting same_day_turnover (#236).
-- Default true keeps half-open [check_in, check_out).
-- When false, no two live bookings on a site may share a calendar day,
-- including check-in and checkout days. The buffer day is not charged.
-- Existing bookings are not rewritten when the setting changes.
-- Leave issue 236 open. Apply after merge. Do not apply to shared Supabase
-- from this PR.

BEGIN;

ALTER TABLE public.campgrounds
  ADD COLUMN IF NOT EXISTS same_day_turnover boolean;

UPDATE public.campgrounds
SET same_day_turnover = true
WHERE same_day_turnover IS NULL;

ALTER TABLE public.campgrounds
  ALTER COLUMN same_day_turnover SET DEFAULT true;

ALTER TABLE public.campgrounds
  ALTER COLUMN same_day_turnover SET NOT NULL;

COMMENT ON COLUMN public.campgrounds.same_day_turnover IS
  'When true (default), a site may have a checkout and a new arrival on the same day '
  '([check_in, check_out)). When false, no two live bookings on a site may share any '
  'calendar day, including checkout. The extra day is not a booked night and is not charged (#236).';

GRANT SELECT (same_day_turnover) ON TABLE public.campgrounds TO authenticated;

-- ---------------------------------------------------------------------------
-- Occupancy helpers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.booking_nights_overlap(
  p_a_in date,
  p_a_out date,
  p_b_in date,
  p_b_out date
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT p_a_in IS NOT NULL
     AND p_a_out IS NOT NULL
     AND p_b_in IS NOT NULL
     AND p_b_out IS NOT NULL
     AND p_a_out > p_a_in
     AND p_b_out > p_b_in
     AND daterange(p_a_in, p_a_out, '[)') && daterange(p_b_in, p_b_out, '[)');
$$;

COMMENT ON FUNCTION public.booking_nights_overlap(date, date, date, date) IS
  'True when two stays share a booked night under half-open [check_in, check_out).';

CREATE OR REPLACE FUNCTION public.site_same_day_turnover(p_site_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(
    (
      SELECT c.same_day_turnover
      FROM public.sites AS s
      JOIN public.campgrounds AS c ON c.id = s.campground_id
      WHERE s.id = p_site_id
    ),
    true
  );
$$;

COMMENT ON FUNCTION public.site_same_day_turnover(uuid) IS
  'Campground same_day_turnover for a site. Missing site defaults to true (#236).';

CREATE OR REPLACE FUNCTION public.booking_dates_conflict(
  p_site_id uuid,
  p_a_in date,
  p_a_out date,
  p_b_in date,
  p_b_out date
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p_a_in IS NOT NULL
     AND p_a_out IS NOT NULL
     AND p_b_in IS NOT NULL
     AND p_b_out IS NOT NULL
     AND p_a_out > p_a_in
     AND p_b_out > p_b_in
     AND CASE
       WHEN public.site_same_day_turnover(p_site_id) THEN
         daterange(p_a_in, p_a_out, '[)') && daterange(p_b_in, p_b_out, '[)')
       ELSE
         daterange(p_a_in, p_a_out, '[]') && daterange(p_b_in, p_b_out, '[]')
     END;
$$;

COMMENT ON FUNCTION public.booking_dates_conflict(uuid, date, date, date, date) IS
  'True when two stays on a site conflict. Same-day turnover on: half-open nights. '
  'Off: any shared calendar day, including check-in and checkout (#236).';

CREATE OR REPLACE FUNCTION public.site_has_turnover_conflict(
  p_site_id uuid,
  p_check_in date,
  p_check_out date,
  p_exclude_booking_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT NOT public.site_same_day_turnover(p_site_id)
     AND p_check_in IS NOT NULL
     AND p_check_out IS NOT NULL
     AND p_check_out > p_check_in
     AND EXISTS (
       SELECT 1
       FROM public.bookings AS b
       WHERE b.site_id = p_site_id
         AND (p_exclude_booking_id IS NULL OR b.id IS DISTINCT FROM p_exclude_booking_id)
         AND b.status_id IN (1, 2, 5)
         AND public.booking_dates_conflict(
               p_site_id, b.check_in, b.check_out, p_check_in, p_check_out
             )
         AND NOT public.booking_nights_overlap(
               b.check_in, b.check_out, p_check_in, p_check_out
             )
         AND (
           b.status_id = 2
           OR (
             b.status_id = 1
             AND (b.hold_expires_at IS NULL OR b.hold_expires_at > now())
           )
           OR (
             b.status_id = 5
             AND public.seasonal_renewal_hold_is_live(b.id)
           )
         )
     )
     -- A booked-night overlap is dates-unavailable, even if another stay only
     -- shares a checkout or arrival day.
     AND NOT EXISTS (
       SELECT 1
       FROM public.bookings AS n
       WHERE n.site_id = p_site_id
         AND (p_exclude_booking_id IS NULL OR n.id IS DISTINCT FROM p_exclude_booking_id)
         AND n.status_id IN (1, 2, 5)
         AND public.booking_nights_overlap(
               n.check_in, n.check_out, p_check_in, p_check_out
             )
         AND (
           n.status_id = 2
           OR (
             n.status_id = 1
             AND (n.hold_expires_at IS NULL OR n.hold_expires_at > now())
           )
           OR (
             n.status_id = 5
             AND public.seasonal_renewal_hold_is_live(n.id)
           )
         )
     );
$$;

COMMENT ON FUNCTION public.site_has_turnover_conflict(uuid, date, date, uuid) IS
  'True when same-day turnover is off and a live booking shares a check-in or checkout '
  'day without sharing a booked night, and no live booking shares a booked night (#236). '
  'Night overlaps stay on bookings_no_overlap.';

REVOKE ALL ON FUNCTION public.booking_nights_overlap(date, date, date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.site_same_day_turnover(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.booking_dates_conflict(uuid, date, date, date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.site_has_turnover_conflict(uuid, date, date, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_nights_overlap(date, date, date, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.site_same_day_turnover(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.booking_dates_conflict(uuid, date, date, date, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.site_has_turnover_conflict(uuid, date, date, uuid) TO service_role;

-- Callers are SECURITY DEFINER (owner executes the helpers). Do not grant
-- anon/authenticated EXECUTE: that would expose site_same_day_turnover as an RPC.

-- ---------------------------------------------------------------------------
-- Write enforcement (concurrent inserts serialize on the site lock)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.bookings_refuse_same_day_turnover()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_pending int;
  v_confirmed int;
  v_renewal int;
BEGIN
  v_pending := public._campy_booking_status_id('pending');
  v_confirmed := public._campy_booking_status_id('confirmed');
  v_renewal := public._campy_booking_status_id('renewal_hold');

  IF NEW.status_id IS DISTINCT FROM v_pending
     AND NEW.status_id IS DISTINCT FROM v_confirmed
     AND NEW.status_id IS DISTINCT FROM v_renewal THEN
    RETURN NEW;
  END IF;

  IF NEW.check_in IS NULL
     OR NEW.check_out IS NULL
     OR NEW.check_out <= NEW.check_in THEN
    RETURN NEW;
  END IF;

  -- Turning the setting off must not invalidate rows that already occupy the site.
  -- An expired hold does not occupy, so reviving it must re-check the turnover day.
  IF TG_OP = 'UPDATE'
     AND NEW.site_id IS NOT DISTINCT FROM OLD.site_id
     AND NEW.check_in IS NOT DISTINCT FROM OLD.check_in
     AND NEW.check_out IS NOT DISTINCT FROM OLD.check_out
     AND (
       OLD.status_id = v_confirmed
       OR (
         OLD.status_id = v_pending
         AND (OLD.hold_expires_at IS NULL OR OLD.hold_expires_at > now())
       )
       OR (
         OLD.status_id = v_renewal
         AND public.seasonal_renewal_hold_is_live(OLD.id)
       )
     ) THEN
    RETURN NEW;
  END IF;

  PERFORM public._campy_lock_site_availability(NEW.site_id);

  IF public.site_has_turnover_conflict(
       NEW.site_id, NEW.check_in, NEW.check_out, NEW.id
     ) THEN
    RAISE EXCEPTION 'bookings share a turnover day on this site'
      USING ERRCODE = 'U0007',
            DETAIL = 'same_day_turnover',
            HINT = 'This campground does not allow a checkout and a new arrival on the same day.';
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.bookings_refuse_same_day_turnover() IS
  'BEFORE INSERT/UPDATE on bookings: when the campground has same_day_turnover off, '
  'reject a new occupying stay that shares a calendar day with another live booking. '
  'Unchanged existing occupying rows are left alone (#236). Locks the site first.';

REVOKE ALL ON FUNCTION public.bookings_refuse_same_day_turnover() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_bookings_refuse_same_day_turnover ON public.bookings;
CREATE TRIGGER trg_bookings_refuse_same_day_turnover
  BEFORE INSERT OR UPDATE ON public.bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.bookings_refuse_same_day_turnover();

-- ---------------------------------------------------------------------------
-- Park-ops note: existing bookings that already share a turnover day
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.campground_has_shared_turnover_day(p_campground_id uuid)
RETURNS boolean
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

  RETURN EXISTS (
    SELECT 1
    FROM public.bookings AS a
    JOIN public.sites AS s ON s.id = a.site_id
    JOIN public.bookings AS b
      ON b.site_id = a.site_id
     AND b.id > a.id
    WHERE s.campground_id = p_campground_id
      AND a.status_id IN (1, 2, 5)
      AND b.status_id IN (1, 2, 5)
      AND daterange(a.check_in, a.check_out, '[]') && daterange(b.check_in, b.check_out, '[]')
      AND NOT (
        daterange(a.check_in, a.check_out, '[)') && daterange(b.check_in, b.check_out, '[)')
      )
      AND (
        a.status_id = 2
        OR (a.status_id = 1 AND (a.hold_expires_at IS NULL OR a.hold_expires_at > now()))
        OR (a.status_id = 5 AND public.seasonal_renewal_hold_is_live(a.id))
      )
      AND (
        b.status_id = 2
        OR (b.status_id = 1 AND (b.hold_expires_at IS NULL OR b.hold_expires_at > now()))
        OR (b.status_id = 5 AND public.seasonal_renewal_hold_is_live(b.id))
      )
      AND LEAST(a.check_out, b.check_out)
            >= public.campground_local_date(p_campground_id)
  );
END;
$$;

COMMENT ON FUNCTION public.campground_has_shared_turnover_day(uuid) IS
  'True when live bookings on this campground share a checkout/arrival day that is '
  'today or later in the park timezone. Park ops only. Does not change those bookings (#236).';

REVOKE ALL ON FUNCTION public.campground_has_shared_turnover_day(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.campground_has_shared_turnover_day(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.campground_has_shared_turnover_day(uuid) TO authenticated;


-- patched patched_site_stay_is_free.sql
CREATE OR REPLACE FUNCTION search_private.site_stay_is_free(p_site_id uuid, p_check_in date, p_check_out date)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
        AND s.stay_mode IS DISTINCT FROM 'seasonal'
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.bookings AS b
      WHERE b.site_id = p_site_id
        AND b.status_id IN (1, 2, 5)
        AND public.booking_dates_conflict(
              p_site_id, b.check_in, b.check_out, p_check_in, p_check_out
            )
        AND (
          b.status_id = 2
          OR (
            b.status_id = 1
            AND (
              b.hold_expires_at IS NULL
              OR b.hold_expires_at > now()
            )
          )
          OR (
            b.status_id = 5
            AND public.seasonal_renewal_hold_is_live(b.id)
          )
        )
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.site_availability_blocks AS blk
      WHERE blk.site_id = p_site_id
        AND daterange(blk.starts_on, blk.ends_on, '[)')
            && daterange(p_check_in, p_check_out, '[)')
    );
$function$;


-- patched patched_seasonal_window_is_free.sql
CREATE OR REPLACE FUNCTION public.seasonal_window_is_free(p_site_id uuid, p_check_in date, p_check_out date)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT
    p_site_id IS NOT NULL
    AND p_check_in IS NOT NULL
    AND p_check_out IS NOT NULL
    AND p_check_out > p_check_in
    AND EXISTS (
      SELECT 1
      FROM public.sites AS s
      JOIN public.campgrounds AS c ON c.id = s.campground_id
      WHERE s.id = p_site_id
        AND c.active
        AND s.stay_mode IN ('seasonal', 'both')
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.bookings AS b
      WHERE b.site_id = p_site_id
        AND b.status_id IN (1, 2, 5)
        AND public.booking_dates_conflict(
              p_site_id, b.check_in, b.check_out, p_check_in, p_check_out
            )
        AND (
          b.status_id = 2
          OR (
            b.status_id = 1
            AND (
              b.hold_expires_at IS NULL
              OR b.hold_expires_at > now()
            )
          )
          OR (
            b.status_id = 5
            AND public.seasonal_renewal_hold_is_live(b.id)
          )
        )
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.site_availability_blocks AS blk
      WHERE blk.site_id = p_site_id
        AND daterange(blk.starts_on, blk.ends_on, '[)')
            && daterange(p_check_in, p_check_out, '[)')
    );
$function$;


-- patched patched_create_booking.sql
CREATE OR REPLACE FUNCTION public.create_booking(p_site_id uuid, p_check_in date, p_check_out date, p_user_id uuid DEFAULT NULL::uuid, p_guests integer DEFAULT NULL::integer, p_adults integer DEFAULT NULL::integer, p_child_ages smallint[] DEFAULT NULL::smallint[], p_pets integer DEFAULT NULL::integer, p_payment_mode text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, user_id uuid, site_id uuid, check_in date, check_out date, nights integer, total_price numeric, status_id integer, status_name text, hold_expires_at timestamp with time zone, pending_since timestamp with time zone, created_at timestamp with time zone, updated_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  v_campground_active boolean;
  v_campground_id uuid;
  v_plan_code text;
  v_park_payment_mode text;
  v_currency text;
  v_resolved_mode text;
  v_deposit numeric(10, 2);
  v_due_at_park numeric(10, 2);
  v_row public.bookings%ROWTYPE;
  v_earliest date;
  v_party record;
  v_bands jsonb;
  v_capacity integer;
  v_pets integer;
  v_max_pets smallint;
  v_pet_fee_amount numeric(8, 2);
  v_pet_fee_mode text;
  v_pet_fee_total numeric(10, 2);
  v_pet_friendly boolean;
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

  SELECT * INTO v_party
  FROM public.normalize_stay_party(p_guests, p_adults, p_child_ages);
  IF v_party.ok IS NOT TRUE THEN
    RAISE EXCEPTION 'create_booking: invalid party'
      USING ERRCODE = '22023',
            DETAIL = coalesce(v_party.reason, 'invalid_party');
  END IF;

  IF p_pets IS NULL THEN
    v_pets := 0;
  ELSIF p_pets < 0 OR p_pets > 20 THEN
    RAISE EXCEPTION 'create_booking: invalid pet count'
      USING ERRCODE = '22023',
            DETAIL = 'invalid_pets';
  ELSE
    v_pets := p_pets;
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
    AND public.booking_dates_conflict(
          p_site_id, b.check_in, b.check_out, p_check_in, p_check_out
        );

  IF public.site_dates_blocked(p_site_id, p_check_in, p_check_out) THEN
    RAISE EXCEPTION
      'create_booking: dates blocked (site_dates_blocked)'
      USING ERRCODE = 'U0004',
            HINT = 'Choose dates that are not owner-blocked.';
  END IF;

  IF public.site_has_turnover_conflict(p_site_id, p_check_in, p_check_out, NULL) THEN
    RAISE EXCEPTION 'create_booking: same-day turnover is off'
      USING ERRCODE = 'U0007',
            DETAIL = 'same_day_turnover',
            HINT = 'This campground does not allow a checkout and a new arrival on the same day.';
  END IF;

  SELECT
    s.price_per_night_base,
    s.pricing_rules,
    s.min_stay_nights,
    s.max_guests,
    s.max_pets,
    s.campground_id,
    c.active,
    c.pet_fee_amount,
    c.pet_fee_mode,
    c.plan_code,
    c.payment_mode,
    c.currency
  INTO
    v_price_per_night,
    v_pricing_rules,
    v_min_stay,
    v_max_guests,
    v_max_pets,
    v_campground_id,
    v_campground_active,
    v_pet_fee_amount,
    v_pet_fee_mode,
    v_plan_code,
    v_park_payment_mode,
    v_currency
  FROM public.sites AS s
  JOIN public.campgrounds AS c ON c.id = s.campground_id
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

  v_bands := public.campground_age_bands_snapshot(v_campground_id);

  IF (
       public.site_pricing_rules_has_per_person(coalesce(v_pricing_rules, '{}'::jsonb))
       OR public.age_bands_have_paid_child(v_bands)
     )
     AND v_party.party_set IS NOT TRUE THEN
    RAISE EXCEPTION 'create_booking: guests required for per-person pricing'
      USING ERRCODE = '22023',
            DETAIL = 'guests_required';
  END IF;

  v_capacity := public.stay_party_capacity_count(
    p_guests, p_adults, p_child_ages, v_bands
  );
  IF v_capacity IS NOT NULL AND v_capacity > v_max_guests THEN
    RAISE EXCEPTION 'create_booking: exceeds site max guests'
      USING ERRCODE = '22023',
            DETAIL = 'over_capacity',
            HINT = v_max_guests::text;
  END IF;

  v_pet_friendly := public.campground_is_pet_friendly(v_campground_id);
  IF v_pets > 0 AND v_pet_friendly IS NOT TRUE THEN
    RAISE EXCEPTION 'create_booking: pets not allowed'
      USING ERRCODE = '22023',
            DETAIL = 'pets_not_allowed';
  END IF;
  IF v_pets > 0 AND v_max_pets IS NOT NULL AND v_pets > v_max_pets THEN
    RAISE EXCEPTION 'create_booking: exceeds site max pets'
      USING ERRCODE = '22023',
            DETAIL = 'over_pet_capacity',
            HINT = v_max_pets::text;
  END IF;

  v_total := public.site_stay_total_price(
    v_price_per_night,
    coalesce(v_pricing_rules, '{}'::jsonb),
    p_check_in,
    p_check_out,
    CASE WHEN v_party.party_set THEN v_party.guest_total ELSE NULL END,
    CASE WHEN v_party.party_set THEN v_party.adults ELSE NULL END,
    CASE WHEN v_party.party_set THEN v_party.child_ages ELSE NULL END,
    v_bands,
    v_pets,
    v_pet_fee_amount,
    v_pet_fee_mode
  );
  IF v_total IS NULL THEN
    RAISE EXCEPTION 'create_booking: could not price stay'
      USING ERRCODE = 'P0001';
  END IF;

  v_pet_fee_total := public.stay_pet_fee_total(
    v_pets, v_pet_fee_amount, v_pet_fee_mode, v_nights
  );

  v_resolved_mode := public.campy_resolve_booking_payment_mode(
    v_park_payment_mode, p_payment_mode
  );
  SELECT a.commission_amount, a.deposit_amount, a.amount_due_at_park
    INTO v_commission, v_deposit, v_due_at_park
  FROM public.campy_booking_payment_amounts(
    v_plan_code, v_currency, v_total, v_resolved_mode
  ) AS a;

  INSERT INTO public.bookings AS b (
    user_id,
    site_id,
    check_in,
    check_out,
    total_price,
    status_id,
    commission_amount,
    payment_mode,
    plan_code,
    deposit_amount,
    amount_due_at_park,
    guest_count,
    adult_count,
    child_ages,
    age_bands_snapshot,
    price_base_snapshot,
    pricing_rules_snapshot,
    pet_count,
    pet_fee_snapshot
  )
  VALUES (
    v_user,
    p_site_id,
    p_check_in,
    p_check_out,
    v_total,
    v_pending,
    v_commission,
    v_resolved_mode,
    coalesce(v_plan_code, 'starter'),
    v_deposit,
    v_due_at_park,
    CASE WHEN v_party.party_set THEN v_party.guest_total ELSE NULL END,
    CASE WHEN v_party.party_set THEN v_party.adults ELSE NULL END,
    CASE WHEN v_party.party_set THEN v_party.child_ages ELSE NULL END,
    v_bands,
    v_price_per_night,
    coalesce(v_pricing_rules, '{}'::jsonb),
    v_pets,
    jsonb_build_object(
      'pet_fee_amount', v_pet_fee_amount,
      'pet_fee_mode', v_pet_fee_mode,
      'pet_fee_total', v_pet_fee_total
    )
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
$function$;


-- patched patched_create_seasonal_booking.sql
CREATE OR REPLACE FUNCTION public.create_seasonal_booking(p_site_id uuid, p_season_id uuid, p_guests integer DEFAULT NULL::integer, p_adults integer DEFAULT NULL::integer, p_child_ages smallint[] DEFAULT NULL::smallint[], p_pets integer DEFAULT NULL::integer, p_payment_mode text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, user_id uuid, site_id uuid, check_in date, check_out date, nights integer, total_price numeric, status_id integer, status_name text, hold_expires_at timestamp with time zone, pending_since timestamp with time zone, created_at timestamp with time zone, updated_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid;
  v_pending integer;
  v_cancelled integer;
  v_season public.campground_seasons%ROWTYPE;
  v_mode text;
  v_park uuid;
  v_active boolean;
  v_max_guests integer;
  v_max_pets smallint;
  v_rate numeric;
  v_check_in date;
  v_check_out date;
  v_party record;
  v_bands jsonb;
  v_capacity integer;
  v_pets integer;
  v_commission numeric(8, 2);
  v_plan_code text;
  v_park_payment_mode text;
  v_currency text;
  v_resolved_mode text;
  v_deposit numeric(10, 2);
  v_due_at_park numeric(10, 2);
  v_row public.bookings%ROWTYPE;
  v_earliest date;
BEGIN
  v_user := (SELECT auth.uid());
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'create_seasonal_booking: caller not allowed'
      USING ERRCODE = '42501';
  END IF;
  IF NOT public._campy_profile_is_live(v_user) THEN
    RAISE EXCEPTION 'create_seasonal_booking: guest profile soft-deleted'
      USING ERRCODE = 'U0001';
  END IF;
  IF p_site_id IS NULL OR p_season_id IS NULL THEN
    RAISE EXCEPTION 'create_seasonal_booking: site and season required'
      USING ERRCODE = '22023', DETAIL = 'invalid_args';
  END IF;

  SELECT * INTO v_party
  FROM public.normalize_stay_party(p_guests, p_adults, p_child_ages);
  IF v_party.ok IS NOT TRUE THEN
    RAISE EXCEPTION 'create_seasonal_booking: invalid party'
      USING ERRCODE = '22023',
            DETAIL = coalesce(v_party.reason, 'invalid_party');
  END IF;

  IF p_pets IS NULL THEN
    v_pets := 0;
  ELSIF p_pets < 0 OR p_pets > 20 THEN
    RAISE EXCEPTION 'create_seasonal_booking: invalid pet count'
      USING ERRCODE = '22023', DETAIL = 'invalid_pets';
  ELSE
    v_pets := p_pets;
  END IF;

  PERFORM public._campy_lock_site_availability(p_site_id);
  PERFORM public.release_expired_seasonal_renewal_holds_for_site(p_site_id);

  v_pending := public._campy_booking_status_id('pending');
  v_cancelled := public._campy_booking_status_id('cancelled');
  IF v_pending IS NULL OR v_cancelled IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing pending/cancelled'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT se.* INTO v_season
  FROM public.campground_seasons AS se
  WHERE se.id = p_season_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'create_seasonal_booking: season not found'
      USING ERRCODE = 'P0002';
  END IF;
  IF v_season.active IS NOT TRUE THEN
    RAISE EXCEPTION 'create_seasonal_booking: season is not active'
      USING ERRCODE = '22023', DETAIL = 'season_inactive';
  END IF;

  v_earliest := (timezone('utc', now()))::date - 1;
  IF v_season.start_date < v_earliest THEN
    RAISE EXCEPTION 'create_seasonal_booking: season start in the past'
      USING ERRCODE = '22023', DETAIL = 'in_past';
  END IF;

  v_check_in := v_season.start_date;
  v_check_out := v_season.end_date + 1;

  UPDATE public.bookings AS b
  SET
    status_id = v_cancelled,
    hold_expires_at = NULL,
    updated_at = clock_timestamp()
  WHERE b.site_id = p_site_id
    AND b.status_id = v_pending
    AND b.hold_expires_at IS NOT NULL
    AND b.hold_expires_at <= clock_timestamp()
    AND public.booking_dates_conflict(
          p_site_id, b.check_in, b.check_out, v_check_in, v_check_out
        );

  SELECT s.stay_mode, s.campground_id, s.max_guests, s.max_pets, c.active,
         c.plan_code, c.payment_mode, c.currency
    INTO v_mode, v_park, v_max_guests, v_max_pets, v_active,
         v_plan_code, v_park_payment_mode, v_currency
  FROM public.sites AS s
  JOIN public.campgrounds AS c ON c.id = s.campground_id
  WHERE s.id = p_site_id;

  IF NOT FOUND OR v_active IS NOT TRUE THEN
    RAISE EXCEPTION 'create_seasonal_booking: site not found or inactive park'
      USING ERRCODE = 'P0002';
  END IF;
  IF v_park IS DISTINCT FROM v_season.campground_id THEN
    RAISE EXCEPTION 'create_seasonal_booking: season park mismatch'
      USING ERRCODE = '22023', DETAIL = 'season_park_mismatch';
  END IF;
  IF v_mode IS NULL OR v_mode NOT IN ('seasonal', 'both') THEN
    RAISE EXCEPTION 'create_seasonal_booking: site is not seasonal-eligible'
      USING ERRCODE = '22023', DETAIL = 'site_not_seasonal';
  END IF;

  v_rate := public.seasonal_effective_rate(p_season_id, p_site_id);
  IF v_rate IS NULL THEN
    RAISE EXCEPTION 'create_seasonal_booking: seasonal rate missing'
      USING ERRCODE = '22023', DETAIL = 'missing_rate';
  END IF;

  IF public.site_dates_blocked(p_site_id, v_check_in, v_check_out) THEN
    RAISE EXCEPTION 'create_seasonal_booking: dates blocked (site_dates_blocked)'
      USING ERRCODE = 'U0004',
            HINT = 'Choose a season that is not owner-blocked.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.bookings AS b
    WHERE b.site_id = p_site_id
      AND b.status_id IN (1, 2, 5)
      AND public.booking_nights_overlap(
            b.check_in, b.check_out, v_check_in, v_check_out
          )
      AND (
        b.status_id = 2
        OR (
          b.status_id = 1
          AND (b.hold_expires_at IS NULL OR b.hold_expires_at > now())
        )
        OR (
          b.status_id = 5
          AND public.seasonal_renewal_hold_is_live(b.id)
        )
      )
  ) THEN
    RAISE EXCEPTION 'conflicting key value violates exclusion constraint "bookings_no_overlap"'
      USING ERRCODE = '23P01';
  END IF;

  IF public.site_has_turnover_conflict(p_site_id, v_check_in, v_check_out, NULL) THEN
    RAISE EXCEPTION 'create_seasonal_booking: same-day turnover is off'
      USING ERRCODE = 'U0007',
            DETAIL = 'same_day_turnover',
            HINT = 'This campground does not allow a checkout and a new arrival on the same day.';
  END IF;

  v_bands := public.campground_age_bands_snapshot(v_park);
  v_capacity := public.stay_party_capacity_count(
    p_guests, p_adults, p_child_ages, v_bands
  );
  IF v_capacity IS NOT NULL AND v_capacity > v_max_guests THEN
    RAISE EXCEPTION 'create_seasonal_booking: exceeds site max guests'
      USING ERRCODE = '22023',
            DETAIL = 'over_capacity',
            HINT = v_max_guests::text;
  END IF;

  IF v_pets > 0 AND public.campground_is_pet_friendly(v_park) IS NOT TRUE THEN
    RAISE EXCEPTION 'create_seasonal_booking: pets not allowed'
      USING ERRCODE = '22023', DETAIL = 'pets_not_allowed';
  END IF;
  IF v_pets > 0 AND v_max_pets IS NOT NULL AND v_pets > v_max_pets THEN
    RAISE EXCEPTION 'create_seasonal_booking: exceeds site max pets'
      USING ERRCODE = '22023',
            DETAIL = 'over_pet_capacity',
            HINT = v_max_pets::text;
  END IF;

  v_resolved_mode := public.campy_resolve_booking_payment_mode(
    v_park_payment_mode, p_payment_mode
  );
  SELECT a.commission_amount, a.deposit_amount, a.amount_due_at_park
    INTO v_commission, v_deposit, v_due_at_park
  FROM public.campy_booking_payment_amounts(
    v_plan_code, v_currency, v_rate, v_resolved_mode
  ) AS a;

  INSERT INTO public.bookings AS b (
    user_id,
    site_id,
    check_in,
    check_out,
    total_price,
    status_id,
    commission_amount,
    payment_mode,
    plan_code,
    deposit_amount,
    amount_due_at_park,
    guest_count,
    adult_count,
    child_ages,
    age_bands_snapshot,
    pet_count,
    pet_fee_snapshot,
    stay_type,
    season_id
  ) VALUES (
    v_user,
    p_site_id,
    v_check_in,
    v_check_out,
    v_rate,
    v_pending,
    v_commission,
    v_resolved_mode,
    coalesce(v_plan_code, 'starter'),
    v_deposit,
    v_due_at_park,
    CASE WHEN v_party.party_set THEN v_party.guest_total ELSE NULL END,
    CASE WHEN v_party.party_set THEN v_party.adults ELSE NULL END,
    CASE WHEN v_party.party_set THEN v_party.child_ages ELSE NULL END,
    v_bands,
    v_pets,
    jsonb_build_object(
      'pet_fee_amount', 0,
      'pet_fee_mode', 'per_stay',
      'pet_fee_total', 0
    ),
    'seasonal',
    p_season_id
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
$function$;


-- patched patched_move_block_reason.sql
CREATE OR REPLACE FUNCTION public._campy_booking_site_move_block_reason(p_booking bookings, p_site_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_site public.sites%ROWTYPE;
  v_park public.campgrounds%ROWTYPE;
  v_pending integer;
  v_confirmed integer;
  v_renewal integer;
  v_nights integer;
  v_pets integer;
  v_quote numeric;
BEGIN
  SELECT * INTO v_site FROM public.sites WHERE id = p_site_id;
  IF v_site.id IS NULL THEN
    RETURN 'site_not_found';
  END IF;

  SELECT * INTO v_park FROM public.campgrounds WHERE id = v_site.campground_id;
  IF v_park.id IS NULL OR v_park.active IS NOT TRUE THEN
    RETURN 'inactive_park';
  END IF;

  IF v_site.campground_id IS DISTINCT FROM (
    SELECT s.campground_id FROM public.sites AS s WHERE s.id = p_booking.site_id
  ) THEN
    RETURN 'other_campground';
  END IF;

  IF p_site_id IS NOT DISTINCT FROM p_booking.site_id THEN
    RETURN 'same_site';
  END IF;

  IF p_booking.stay_type = 'nightly' AND v_site.stay_mode = 'seasonal' THEN
    RETURN 'unavailable';
  END IF;

  IF v_site.price_per_night_base IS NULL OR v_site.price_per_night_base < 0 THEN
    RETURN 'missing_price';
  END IF;

  v_nights := p_booking.check_out - p_booking.check_in;
  IF v_site.min_stay_nights IS NULL
     OR v_nights < GREATEST(v_site.min_stay_nights, 1) THEN
    RETURN 'below_min_stay';
  END IF;

  v_pets := coalesce(p_booking.pet_count, 0);
  IF v_pets > 0 AND public.campground_is_pet_friendly(v_park.id) IS NOT TRUE THEN
    RETURN 'pets_not_allowed';
  END IF;
  IF v_pets > 0 AND v_site.max_pets IS NOT NULL AND v_pets > v_site.max_pets THEN
    RETURN 'over_pet_capacity';
  END IF;

  v_pending := public._campy_booking_status_id('pending');
  v_confirmed := public._campy_booking_status_id('confirmed');
  v_renewal := public._campy_booking_status_id('renewal_hold');

  IF public.site_dates_blocked(p_site_id, p_booking.check_in, p_booking.check_out) THEN
    RETURN 'unavailable';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.bookings AS b
    WHERE b.site_id = p_site_id
      AND b.id IS DISTINCT FROM p_booking.id
      AND (
        (
          b.status_id IN (v_pending, v_confirmed)
          AND (
            b.status_id = v_confirmed
            OR b.hold_expires_at IS NULL
            OR b.hold_expires_at > clock_timestamp()
          )
        )
        OR (
          b.status_id = v_renewal
          AND public.seasonal_renewal_hold_is_live(b.id)
        )
      )
      AND public.booking_nights_overlap(
            b.check_in, b.check_out, p_booking.check_in, p_booking.check_out
          )
  ) THEN
    RETURN 'unavailable';
  END IF;

  IF public.site_has_turnover_conflict(
       p_site_id, p_booking.check_in, p_booking.check_out, p_booking.id
     ) THEN
    RETURN 'same_day_turnover';
  END IF;

  v_quote := public._campy_booking_site_move_quote(p_booking, p_site_id);
  IF v_quote IS NULL THEN
    RETURN 'missing_price';
  END IF;

  RETURN NULL;
END;
$function$;


-- patched patched_move_booking_site.sql
CREATE OR REPLACE FUNCTION public.move_booking_site(p_booking_id uuid, p_target_site_id uuid, p_keep_price boolean DEFAULT true, p_reason text DEFAULT NULL::text)
 RETURNS TABLE(booking_id uuid, site_id uuid, total_price numeric, price_kept boolean, move_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_booking public.bookings%ROWTYPE;
  v_from_site uuid;
  v_to_site uuid;
  v_campground_id uuid;
  v_reason text;
  v_block text;
  v_quote numeric;
  v_old_total numeric(10, 2);
  v_new_total numeric(10, 2);
  v_keep boolean;
  v_price numeric(10, 2);
  v_rules jsonb;
  v_commission numeric(8, 2);
  v_plan_code text;
  v_currency text;
  v_deposit numeric(10, 2);
  v_due_at_park numeric(10, 2);
  v_move_id uuid;
  v_pending integer;
  v_cancelled integer;
  v_lock_a uuid;
  v_lock_b uuid;
BEGIN
  IF p_target_site_id IS NULL THEN
    RAISE EXCEPTION 'target site required'
      USING ERRCODE = '22023',
            DETAIL = 'invalid_site';
  END IF;

  v_booking := public._campy_booking_site_move_load(p_booking_id);
  v_from_site := v_booking.site_id;
  v_to_site := p_target_site_id;

  -- Reject a missing, same, or other-campground target before taking its lock.
  SELECT s.campground_id INTO v_campground_id
  FROM public.sites AS s
  WHERE s.id = v_from_site;

  IF NOT EXISTS (
    SELECT 1 FROM public.sites AS s WHERE s.id = v_to_site
  ) THEN
    RAISE EXCEPTION 'target site not found'
      USING ERRCODE = 'P0002',
            DETAIL = 'site_not_found';
  END IF;

  IF v_to_site IS NOT DISTINCT FROM v_from_site THEN
    RAISE EXCEPTION 'target site refused'
      USING ERRCODE = '22023',
            DETAIL = 'same_site';
  END IF;

  IF (
    SELECT s.campground_id FROM public.sites AS s WHERE s.id = v_to_site
  ) IS DISTINCT FROM v_campground_id THEN
    RAISE EXCEPTION 'target site refused'
      USING ERRCODE = '22023',
            DETAIL = 'other_campground';
  END IF;

  -- Lock sites in uuid order so two opposite moves cannot deadlock.
  IF v_from_site < v_to_site THEN
    v_lock_a := v_from_site;
    v_lock_b := v_to_site;
  ELSE
    v_lock_a := v_to_site;
    v_lock_b := v_from_site;
  END IF;
  PERFORM public._campy_lock_site_availability(v_lock_a);
  IF v_lock_b IS DISTINCT FROM v_lock_a THEN
    PERFORM public._campy_lock_site_availability(v_lock_b);
  END IF;

  SELECT b.* INTO v_booking
  FROM public.bookings AS b
  WHERE b.id = p_booking_id
  FOR UPDATE;

  -- Re-check eligibility after the row lock.
  v_booking := public._campy_booking_site_move_load(p_booking_id);

  IF v_booking.site_id IS DISTINCT FROM v_from_site THEN
    RAISE EXCEPTION 'booking site changed'
      USING ERRCODE = '40001',
            DETAIL = 'site_changed';
  END IF;

  v_pending := public._campy_booking_status_id('pending');
  v_cancelled := public._campy_booking_status_id('cancelled');

  UPDATE public.bookings AS b
  SET
    status_id = v_cancelled,
    hold_expires_at = NULL,
    updated_at = clock_timestamp()
  WHERE b.site_id = v_to_site
    AND b.status_id = v_pending
    AND b.hold_expires_at IS NOT NULL
    AND b.hold_expires_at <= clock_timestamp()
    AND public.booking_dates_conflict(
          v_to_site, b.check_in, b.check_out, v_booking.check_in, v_booking.check_out
        );

  v_block := public._campy_booking_site_move_block_reason(v_booking, v_to_site);
  IF v_block IS NOT NULL THEN
    IF v_block = 'same_day_turnover' THEN
      RAISE EXCEPTION 'target site same-day turnover is off'
        USING ERRCODE = 'U0007',
              DETAIL = 'same_day_turnover';
    END IF;
    IF v_block = 'unavailable' THEN
      RAISE EXCEPTION 'target site unavailable'
        USING ERRCODE = 'U0004',
              DETAIL = 'unavailable';
    END IF;
    RAISE EXCEPTION 'target site refused'
      USING ERRCODE = '22023',
            DETAIL = v_block;
  END IF;

  v_keep := coalesce(p_keep_price, true);
  v_old_total := v_booking.total_price;
  v_quote := public._campy_booking_site_move_quote(v_booking, v_to_site);

  IF v_keep THEN
    v_new_total := v_old_total;
  ELSE
    v_new_total := v_quote;
    SELECT
      s.price_per_night_base,
      coalesce(s.pricing_rules, '{}'::jsonb),
      c.plan_code,
      c.currency
    INTO v_price, v_rules, v_plan_code, v_currency
    FROM public.sites AS s
    JOIN public.campgrounds AS c ON c.id = s.campground_id
    WHERE s.id = v_to_site;

    IF v_booking.payment_mode = 'pay_at_park'
       AND v_booking.status_id = public._campy_booking_status_id('confirmed') THEN
      -- The online deposit was already collected. Keep it and re-quote only
      -- what is still due at the park.
      v_commission := coalesce(v_booking.commission_amount, v_booking.deposit_amount, 0);
      v_deposit := coalesce(v_booking.deposit_amount, 0);
      v_due_at_park := round(greatest(v_new_total - v_deposit, 0), 2);
    ELSE
      SELECT a.commission_amount, a.deposit_amount, a.amount_due_at_park
        INTO v_commission, v_deposit, v_due_at_park
      FROM public.campy_booking_payment_amounts(
        coalesce(v_booking.plan_code, v_plan_code),
        v_currency,
        v_new_total,
        v_booking.payment_mode
      ) AS a;
    END IF;

    UPDATE public.bookings AS b
    SET
      site_id = v_to_site,
      total_price = v_new_total,
      commission_amount = v_commission,
      deposit_amount = v_deposit,
      amount_due_at_park = v_due_at_park,
      price_base_snapshot = v_price,
      pricing_rules_snapshot = v_rules,
      updated_at = clock_timestamp()
    WHERE b.id = v_booking.id;
  END IF;

  IF v_keep THEN
    UPDATE public.bookings AS b
    SET
      site_id = v_to_site,
      updated_at = clock_timestamp()
    WHERE b.id = v_booking.id;
  END IF;

  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  IF v_reason IS NOT NULL AND char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'reason too long'
      USING ERRCODE = '22023',
            DETAIL = 'reason_too_long';
  END IF;

  INSERT INTO public.booking_site_moves (
    booking_id,
    campground_id,
    from_site_id,
    to_site_id,
    actor_id,
    price_kept,
    old_total,
    new_total,
    reason
  ) VALUES (
    v_booking.id,
    v_campground_id,
    v_from_site,
    v_to_site,
    (SELECT auth.uid()),
    v_keep,
    v_old_total,
    v_new_total,
    v_reason
  )
  RETURNING id INTO v_move_id;

  RETURN QUERY
  SELECT v_booking.id, v_to_site, v_new_total, v_keep, v_move_id;
END;
$function$;


-- patched patched_rollover.sql
CREATE OR REPLACE FUNCTION public.rollover_seasonal_renewals(p_campground_id uuid, p_target_season_id uuid)
 RETURNS TABLE(source_booking_id uuid, renewal_booking_id uuid, site_id uuid, outcome text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_target public.campground_seasons%ROWTYPE;
  v_prior uuid;
  v_renewal integer;
  v_confirmed integer;
  v_rate numeric;
  v_new uuid;
  v_guest uuid;
  v_site uuid;
  v_source uuid;
  v_guests smallint;
  v_mode text;
BEGIN
  IF p_campground_id IS NULL OR NOT public.can_manage_campground(p_campground_id) THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  PERFORM public.release_expired_seasonal_renewal_holds(5000);

  SELECT * INTO v_target
  FROM public.campground_seasons
  WHERE id = p_target_season_id
    AND campground_id = p_campground_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'season not found'
      USING ERRCODE = 'P0002';
  END IF;
  IF v_target.active IS NOT TRUE THEN
    RAISE EXCEPTION 'target season is not active'
      USING ERRCODE = '22023', DETAIL = 'season_inactive';
  END IF;
  -- A hold is live only while the park-local date is before the deadline.
  -- Rollover on or after that date would insert holds that are already dead.
  IF v_target.renewal_deadline IS NOT NULL
     AND public.campground_local_date(p_campground_id) >= v_target.renewal_deadline THEN
    RAISE EXCEPTION 'renewal deadline has passed'
      USING ERRCODE = '22023', DETAIL = 'renewal_deadline_passed';
  END IF;

  SELECT se.id INTO v_prior
  FROM public.campground_seasons AS se
  WHERE se.campground_id = p_campground_id
    AND se.end_date < v_target.start_date
  ORDER BY se.end_date DESC, se.start_date DESC, se.id DESC
  LIMIT 1;

  IF v_prior IS NULL THEN
    RAISE EXCEPTION 'no prior season to roll over'
      USING ERRCODE = '22023', DETAIL = 'no_prior_season';
  END IF;

  SELECT id INTO v_renewal FROM public.booking_statuses WHERE name = 'renewal_hold';
  SELECT id INTO v_confirmed FROM public.booking_statuses WHERE name = 'confirmed';

  FOR v_source, v_guest, v_site, v_guests IN
    SELECT b.id, b.user_id, b.site_id, b.guest_count
    FROM public.bookings AS b
    WHERE b.season_id = v_prior
      AND b.stay_type = 'seasonal'
      AND b.status_id = v_confirmed
    ORDER BY b.site_id, b.id
  LOOP
    source_booking_id := v_source;
    site_id := v_site;
    renewal_booking_id := NULL;

    -- already_held is only this guest's own renewal or confirmation.
    -- Another guest on the same site is a conflict, not a completed rollover.
    IF EXISTS (
      SELECT 1
      FROM public.bookings AS existing
      WHERE existing.season_id = p_target_season_id
        AND existing.site_id = v_site
        AND existing.user_id = v_guest
        AND existing.stay_type = 'seasonal'
        AND (
          existing.status_id = v_confirmed
          OR (
            existing.status_id = v_renewal
            AND public.seasonal_renewal_hold_is_live(existing.id)
          )
        )
    ) THEN
      outcome := 'already_held';
      RETURN NEXT;
      CONTINUE;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.bookings AS existing
      WHERE existing.site_id = v_site
        AND existing.user_id IS DISTINCT FROM v_guest
        AND public.booking_dates_conflict(
              v_site,
              existing.check_in,
              existing.check_out,
              v_target.start_date,
              v_target.end_date + 1
            )
        AND (
          existing.status_id = v_confirmed
          OR (
            existing.status_id = v_renewal
            AND public.seasonal_renewal_hold_is_live(existing.id)
          )
          OR (
            existing.status_id = (
              SELECT id FROM public.booking_statuses WHERE name = 'pending'
            )
            AND (
              existing.hold_expires_at IS NULL
              OR existing.hold_expires_at > now()
            )
          )
        )
    ) THEN
      outcome := 'conflict';
      RETURN NEXT;
      CONTINUE;
    END IF;

    SELECT s.stay_mode INTO v_mode FROM public.sites AS s WHERE s.id = v_site;
    IF v_mode IS NULL OR v_mode NOT IN ('seasonal', 'both') THEN
      outcome := 'site_not_seasonal';
      RETURN NEXT;
      CONTINUE;
    END IF;

    v_rate := public.seasonal_effective_rate(p_target_season_id, v_site);
    IF v_rate IS NULL THEN
      outcome := 'missing_rate';
      RETURN NEXT;
      CONTINUE;
    END IF;

    BEGIN
      INSERT INTO public.bookings (
        user_id,
        site_id,
        check_in,
        check_out,
        total_price,
        status_id,
        stay_type,
        season_id,
        guest_count,
        hold_expires_at
      ) VALUES (
        v_guest,
        v_site,
        v_target.start_date,
        v_target.end_date + 1,
        v_rate,
        v_renewal,
        'seasonal',
        p_target_season_id,
        COALESCE(v_guests, 1),
        NULL
      )
      RETURNING id INTO v_new;
      renewal_booking_id := v_new;
      outcome := 'held';
    EXCEPTION
      WHEN exclusion_violation THEN
        outcome := 'conflict';
      WHEN SQLSTATE 'U0004' THEN
        outcome := 'conflict';
      WHEN SQLSTATE 'U0007' THEN
        outcome := 'conflict';
    END;
    RETURN NEXT;
  END LOOP;
END;
$function$;


COMMENT ON FUNCTION search_private.site_stay_is_free(uuid, date, date) IS
  'True when the site is free for a nightly stay. Honors campground same_day_turnover: '
  'on keeps half-open nights; off treats checkout day as occupied for a new arrival (#236).';

COMMENT ON FUNCTION public.seasonal_window_is_free(uuid, date, date) IS
  'True when a seasonal window is free. Honors campground same_day_turnover (#236).';

-- Append same_day_turnover so existing admin view column order stays stable.
CREATE OR REPLACE VIEW public.v_campgrounds_admin AS
SELECT
  c.id,
  c.owner_id,
  p.full_name AS owner_full_name,
  p.email AS owner_email,
  c.name,
  c.description,
  c.address,
  c.city,
  c.province,
  c.country,
  c.website,
  c.phone,
  c.active,
  c.commission_type_id,
  c.commission_value,
  st_y(c.location::geometry) AS latitude,
  st_x(c.location::geometry) AS longitude,
  c.currency,
  c.cover_photo,
  ct.name AS commission_type_name,
  c.photos,
  c.postal_code,
  c.timezone,
  c.plan_code,
  c.payment_mode,
  c.same_day_turnover
FROM public.campgrounds AS c
LEFT JOIN public.profiles AS p ON c.owner_id = p.id
LEFT JOIN public.commission_types AS ct ON ct.id = c.commission_type_id;

COMMENT ON VIEW public.v_campgrounds_admin IS
  'Admin catalog of all campgrounds + owner identity + commission + plan, payment mode, '
  'and same_day_turnover (#236).';

REVOKE ALL ON TABLE public.v_campgrounds_admin FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_campgrounds_admin(p_id uuid DEFAULT NULL)
RETURNS SETOF public.v_campgrounds_admin
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_is_platform boolean := public.is_platform_admin();
  v_is_support boolean := public.is_support_admin();
  v_is_owner_role boolean;
  r public.v_campgrounds_admin%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'authentication required'
      USING ERRCODE = '42501';
  END IF;

  IF v_is_support THEN
    FOR r IN
      SELECT v.*
      FROM public.v_campgrounds_admin AS v
      WHERE p_id IS NULL OR v.id = p_id
      ORDER BY v.name
    LOOP
      IF NOT v_is_platform THEN
        r.commission_type_id := NULL;
        r.commission_value := NULL;
        r.commission_type_name := NULL;
      END IF;
      RETURN NEXT r;
    END LOOP;
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.profiles AS p
    INNER JOIN public.user_roles AS rrole ON rrole.id = p.role_id
    WHERE p.id = v_uid
      AND p.deleted_at IS NULL
      AND rrole.code = 'owner'
  )
  INTO v_is_owner_role;

  IF NOT v_is_owner_role THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  FOR r IN
    SELECT v.*
    FROM public.v_campgrounds_admin AS v
    WHERE v.owner_id = v_uid
      AND (p_id IS NULL OR v.id = p_id)
    ORDER BY v.name
  LOOP
    r.commission_type_id := NULL;
    r.commission_value := NULL;
    r.commission_type_name := NULL;
    RETURN NEXT r;
  END LOOP;
END;
$$;

COMMENT ON FUNCTION public.get_campgrounds_admin(uuid) IS
  'Park catalog for park ops. Includes same_day_turnover (#236). platform_admin: all + commission.';

REVOKE ALL ON FUNCTION public.get_campgrounds_admin(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_campgrounds_admin(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_campgrounds_admin(uuid) TO authenticated;

COMMIT;

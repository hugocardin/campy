-- Issue 222: park-ops move of a pending hold or confirmed booking to another
-- available site in the same campground.
-- Leave the issue open. Apply this file only after merge.
-- Do not apply to shared/live Supabase from this PR.
-- Timestamp is after main's 20261224090000 and open PR 224's 20261224100000.

BEGIN;

CREATE TABLE IF NOT EXISTS public.booking_site_moves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.bookings (id) ON DELETE CASCADE,
  campground_id uuid NOT NULL REFERENCES public.campgrounds (id) ON DELETE CASCADE,
  from_site_id uuid REFERENCES public.sites (id) ON DELETE SET NULL,
  to_site_id uuid REFERENCES public.sites (id) ON DELETE SET NULL,
  actor_id uuid NOT NULL REFERENCES public.profiles (id) ON DELETE RESTRICT,
  price_kept boolean NOT NULL,
  old_total numeric(10, 2) NOT NULL,
  new_total numeric(10, 2) NOT NULL,
  reason text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT booking_site_moves_sites_differ CHECK (
    from_site_id IS NULL
    OR to_site_id IS NULL
    OR from_site_id <> to_site_id
  ),
  CONSTRAINT booking_site_moves_reason_len CHECK (
    reason IS NULL OR char_length(reason) <= 500
  ),
  CONSTRAINT booking_site_moves_totals_nonneg CHECK (
    old_total >= 0 AND new_total >= 0
  )
);

COMMENT ON TABLE public.booking_site_moves IS
  'Append-only park-ops audit of booking site moves (#222). '
  'Written only by move_booking_site. Park managers may SELECT. '
  'price_kept true = original total kept; false = re-quoted. '
  'from_site_id and to_site_id SET NULL so a vacated site can still be '
  'hard-deleted; bookings.site_id already RESTRICTs the site a booking is on. '
  'actor_id RESTRICT matches bookings.user_id: accounts are anonymized, '
  'not hard-deleted.';

COMMENT ON COLUMN public.booking_site_moves.actor_id IS
  'Live profile that moved the booking (auth.uid()). '
  'FK ON DELETE RESTRICT matches bookings.user_id (#80).';

CREATE INDEX IF NOT EXISTS booking_site_moves_booking_created_idx
  ON public.booking_site_moves (booking_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS booking_site_moves_campground_created_idx
  ON public.booking_site_moves (campground_id, created_at DESC, id DESC);

ALTER TABLE public.booking_site_moves ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS booking_site_moves_select_park_ops
  ON public.booking_site_moves;
CREATE POLICY booking_site_moves_select_park_ops
  ON public.booking_site_moves
  FOR SELECT TO authenticated
  USING ((SELECT public.can_manage_campground(campground_id)));

REVOKE ALL ON TABLE public.booking_site_moves FROM PUBLIC;
REVOKE ALL ON TABLE public.booking_site_moves FROM anon;
REVOKE ALL ON TABLE public.booking_site_moves FROM authenticated;
GRANT SELECT ON TABLE public.booking_site_moves TO authenticated;
GRANT ALL ON TABLE public.booking_site_moves TO service_role;

-- Compatibility warnings: never a hard block (#222).
CREATE OR REPLACE FUNCTION public._campy_booking_site_move_warnings(
  p_from_site_id uuid,
  p_to_site_id uuid,
  p_guest_count integer,
  p_adult_count integer,
  p_child_ages smallint[],
  p_age_bands jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_from public.sites%ROWTYPE;
  v_to public.sites%ROWTYPE;
  v_from_type text;
  v_to_type text;
  v_missing smallint[];
  v_capacity integer;
  v_warnings jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v_from FROM public.sites WHERE id = p_from_site_id;
  SELECT * INTO v_to FROM public.sites WHERE id = p_to_site_id;
  IF v_from.id IS NULL OR v_to.id IS NULL THEN
    RETURN v_warnings;
  END IF;

  SELECT st.code INTO v_from_type
  FROM public.site_types AS st WHERE st.id = v_from.site_type_id;
  SELECT st.code INTO v_to_type
  FROM public.site_types AS st WHERE st.id = v_to.site_type_id;

  -- Warn only when the target max is shorter than the current site max.
  -- If either max is NULL, there is no recorded current limit to compare,
  -- so do not invent an unrestricted-to-capped warning.
  IF v_from.max_rig_length IS NOT NULL
     AND v_to.max_rig_length IS NOT NULL
     AND v_to.max_rig_length < v_from.max_rig_length THEN
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object(
      'code', 'rig_length',
      'current_max', v_from.max_rig_length,
      'target_max', v_to.max_rig_length
    ));
  END IF;

  SELECT coalesce(array_agg(amp ORDER BY amp), '{}'::smallint[])
    INTO v_missing
  FROM unnest(coalesce(v_from.electricity_amps, '{}'::smallint[])) AS amp
  WHERE NOT (amp = ANY (coalesce(v_to.electricity_amps, '{}'::smallint[])));

  IF cardinality(v_missing) > 0 THEN
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object(
      'code', 'amps',
      'missing', to_jsonb(v_missing)
    ));
  END IF;

  IF v_from.site_type_id IS DISTINCT FROM v_to.site_type_id THEN
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object(
      'code', 'site_type',
      'from_code', v_from_type,
      'to_code', v_to_type
    ));
  END IF;

  v_capacity := public.stay_party_capacity_count(
    p_guest_count, p_adult_count, p_child_ages, p_age_bands
  );
  -- Legacy guest_count without adult/child snapshots still counts.
  IF v_capacity IS NULL AND p_guest_count IS NOT NULL THEN
    v_capacity := p_guest_count;
  END IF;
  IF v_capacity IS NOT NULL AND v_capacity > v_to.max_guests THEN
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object(
      'code', 'party_size',
      'party', v_capacity,
      'max_guests', v_to.max_guests
    ));
  END IF;

  RETURN v_warnings;
END;
$$;

COMMENT ON FUNCTION public._campy_booking_site_move_warnings(
  uuid, uuid, integer, integer, smallint[], jsonb
) IS
  'Park-ops site-move warnings (#222): shorter target max rig, missing outlet '
  'amps the current site has, any site-type change, party over target max guests. '
  'Does not use the guest profile. service_role / DEFINER callers only.';

REVOKE ALL ON FUNCTION public._campy_booking_site_move_warnings(
  uuid, uuid, integer, integer, smallint[], jsonb
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_booking_site_move_warnings(
  uuid, uuid, integer, integer, smallint[], jsonb
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public._campy_booking_site_move_warnings(
  uuid, uuid, integer, integer, smallint[], jsonb
) TO service_role;

CREATE OR REPLACE FUNCTION public._campy_booking_site_move_quote(
  p_booking public.bookings,
  p_site_id uuid
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_price numeric(10, 2);
  v_rules jsonb;
  v_bands jsonb;
  v_pets integer;
  v_pet_amount numeric;
  v_pet_mode text;
  v_guests integer;
BEGIN
  SELECT s.price_per_night_base, coalesce(s.pricing_rules, '{}'::jsonb)
    INTO v_price, v_rules
  FROM public.sites AS s
  WHERE s.id = p_site_id;

  IF v_price IS NULL OR v_price < 0 THEN
    RETURN NULL;
  END IF;

  v_bands := CASE
    WHEN p_booking.age_bands_snapshot IS NULL
      OR jsonb_typeof(p_booking.age_bands_snapshot) IS DISTINCT FROM 'array'
      THEN '[]'::jsonb
    ELSE p_booking.age_bands_snapshot
  END;
  v_pets := coalesce(p_booking.pet_count, 0);
  v_pet_amount := CASE
    WHEN p_booking.pet_fee_snapshot IS NULL THEN 0
    ELSE coalesce((p_booking.pet_fee_snapshot ->> 'pet_fee_amount')::numeric, 0)
  END;
  v_pet_mode := CASE
    WHEN p_booking.pet_fee_snapshot IS NULL THEN 'per_night'
    ELSE coalesce(p_booking.pet_fee_snapshot ->> 'pet_fee_mode', 'per_night')
  END;
  v_guests := p_booking.guest_count;

  IF (
       public.site_pricing_rules_has_per_person(v_rules)
       OR public.age_bands_have_paid_child(v_bands)
     )
     AND p_booking.adult_count IS NULL
     AND v_guests IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN public.site_stay_total_price(
    v_price,
    v_rules,
    p_booking.check_in,
    p_booking.check_out,
    v_guests,
    p_booking.adult_count,
    p_booking.child_ages,
    v_bands,
    v_pets,
    v_pet_amount,
    v_pet_mode
  );
END;
$$;

COMMENT ON FUNCTION public._campy_booking_site_move_quote(public.bookings, uuid) IS
  'Quoted stay total for a booking on a target site (#222). Uses the booking '
  'party, frozen age bands, and frozen pet-fee snapshot with the target site '
  'live base price and pricing rules. NULL when the stay cannot be priced.';

REVOKE ALL ON FUNCTION public._campy_booking_site_move_quote(public.bookings, uuid)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_booking_site_move_quote(public.bookings, uuid)
  FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public._campy_booking_site_move_quote(public.bookings, uuid)
  TO service_role;

-- Hard blocks shared by list and move. Availability ignores this booking and
-- treats expired pending holds as free (move releases them before UPDATE).
CREATE OR REPLACE FUNCTION public._campy_booking_site_move_block_reason(
  p_booking public.bookings,
  p_site_id uuid
)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_site public.sites%ROWTYPE;
  v_park public.campgrounds%ROWTYPE;
  v_pending integer;
  v_confirmed integer;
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

  IF public.site_dates_blocked(p_site_id, p_booking.check_in, p_booking.check_out) THEN
    RETURN 'unavailable';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.bookings AS b
    WHERE b.site_id = p_site_id
      AND b.id IS DISTINCT FROM p_booking.id
      AND b.status_id IN (v_pending, v_confirmed)
      AND (
        b.status_id = v_confirmed
        OR b.hold_expires_at IS NULL
        OR b.hold_expires_at > clock_timestamp()
      )
      AND daterange(b.check_in, b.check_out, '[)')
          && daterange(p_booking.check_in, p_booking.check_out, '[)')
  ) THEN
    RETURN 'unavailable';
  END IF;

  v_quote := public._campy_booking_site_move_quote(p_booking, p_site_id);
  IF v_quote IS NULL THEN
    RETURN 'missing_price';
  END IF;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public._campy_booking_site_move_block_reason(public.bookings, uuid) IS
  'NULL when a target site may receive this booking (#222). Hard blocks match '
  'create_booking except party-over-capacity, which is a warning only. '
  'service_role / DEFINER callers only.';

REVOKE ALL ON FUNCTION public._campy_booking_site_move_block_reason(public.bookings, uuid)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_booking_site_move_block_reason(public.bookings, uuid)
  FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public._campy_booking_site_move_block_reason(public.bookings, uuid)
  TO service_role;

CREATE OR REPLACE FUNCTION public._campy_booking_site_move_load(
  p_booking_id uuid
)
RETURNS public.bookings
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_booking public.bookings%ROWTYPE;
  v_campground_id uuid;
  v_status text;
  v_tz text;
  v_today date;
  v_pending integer;
  v_confirmed integer;
BEGIN
  IF p_booking_id IS NULL OR (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  SELECT b.* INTO v_booking
  FROM public.bookings AS b
  WHERE b.id = p_booking_id;

  IF v_booking.id IS NULL THEN
    RAISE EXCEPTION 'booking not found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT s.campground_id INTO v_campground_id
  FROM public.sites AS s
  WHERE s.id = v_booking.site_id;

  IF v_campground_id IS NULL
     OR NOT public.can_manage_campground(v_campground_id) THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  SELECT bs.name INTO v_status
  FROM public.booking_statuses AS bs
  WHERE bs.id = v_booking.status_id;

  v_pending := public._campy_booking_status_id('pending');
  v_confirmed := public._campy_booking_status_id('confirmed');

  IF v_booking.status_id IS DISTINCT FROM v_pending
     AND v_booking.status_id IS DISTINCT FROM v_confirmed THEN
    RAISE EXCEPTION 'booking cannot be moved'
      USING ERRCODE = '22023',
            DETAIL = 'not_movable';
  END IF;

  IF v_booking.status_id = v_pending
     AND v_booking.hold_expires_at IS NOT NULL
     AND v_booking.hold_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'booking cannot be moved'
      USING ERRCODE = '22023',
            DETAIL = 'not_movable';
  END IF;

  SELECT c.timezone INTO v_tz
  FROM public.campgrounds AS c
  WHERE c.id = v_campground_id;

  v_today := (timezone(coalesce(v_tz, 'America/Toronto'), clock_timestamp()))::date;
  IF v_booking.check_out <= v_today THEN
    RAISE EXCEPTION 'booking cannot be moved'
      USING ERRCODE = '22023',
            DETAIL = 'stay_ended';
  END IF;

  RETURN v_booking;
END;
$$;

COMMENT ON FUNCTION public._campy_booking_site_move_load(uuid) IS
  'Loads a booking the caller may manage and refuses stays that are not a live '
  'pending hold or confirmed stay still in progress or upcoming (#222).';

REVOKE ALL ON FUNCTION public._campy_booking_site_move_load(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_booking_site_move_load(uuid)
  FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public._campy_booking_site_move_load(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.list_booking_site_move_candidates(
  p_booking_id uuid
)
RETURNS TABLE (
  site_id uuid,
  site_name text,
  site_type_code text,
  max_rig_length numeric,
  electricity_amps smallint[],
  max_guests smallint,
  quoted_price numeric,
  warnings jsonb
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_booking public.bookings%ROWTYPE;
  v_campground_id uuid;
BEGIN
  v_booking := public._campy_booking_site_move_load(p_booking_id);

  SELECT s.campground_id INTO v_campground_id
  FROM public.sites AS s
  WHERE s.id = v_booking.site_id;

  RETURN QUERY
  SELECT
    s.id,
    s.name,
    st.code,
    s.max_rig_length,
    s.electricity_amps,
    s.max_guests,
    public._campy_booking_site_move_quote(v_booking, s.id),
    public._campy_booking_site_move_warnings(
      v_booking.site_id,
      s.id,
      v_booking.guest_count,
      v_booking.adult_count,
      v_booking.child_ages,
      v_booking.age_bands_snapshot
    )
  FROM public.sites AS s
  JOIN public.site_types AS st ON st.id = s.site_type_id
  WHERE s.campground_id = v_campground_id
    AND public._campy_booking_site_move_block_reason(v_booking, s.id) IS NULL
  ORDER BY s.name ASC, s.id ASC;
END;
$$;

COMMENT ON FUNCTION public.list_booking_site_move_candidates(uuid) IS
  'Available same-campground sites for a park-ops booking move (#222), with '
  'quoted price and compatibility warnings. Requires can_manage_campground.';

REVOKE ALL ON FUNCTION public.list_booking_site_move_candidates(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_booking_site_move_candidates(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.list_booking_site_move_candidates(uuid)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.list_campground_booking_site_moves(
  p_campground_id uuid
)
RETURNS TABLE (
  id uuid,
  booking_id uuid,
  from_site_id uuid,
  from_site_name text,
  to_site_id uuid,
  to_site_name text,
  actor_id uuid,
  price_kept boolean,
  old_total numeric,
  new_total numeric,
  reason text,
  created_at timestamptz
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

  RETURN QUERY
  SELECT
    m.id,
    m.booking_id,
    m.from_site_id,
    fs.name,
    m.to_site_id,
    ts.name,
    m.actor_id,
    m.price_kept,
    m.old_total,
    m.new_total,
    m.reason,
    m.created_at
  FROM public.booking_site_moves AS m
  LEFT JOIN public.sites AS fs ON fs.id = m.from_site_id
  LEFT JOIN public.sites AS ts ON ts.id = m.to_site_id
  WHERE m.campground_id = p_campground_id
  ORDER BY m.created_at DESC, m.id DESC;
END;
$$;

COMMENT ON FUNCTION public.list_campground_booking_site_moves(uuid) IS
  'Park-ops move history for one campground (#222). Requires can_manage_campground.';

REVOKE ALL ON FUNCTION public.list_campground_booking_site_moves(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_campground_booking_site_moves(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.list_campground_booking_site_moves(uuid)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.move_booking_site(
  p_booking_id uuid,
  p_target_site_id uuid,
  p_keep_price boolean DEFAULT true,
  p_reason text DEFAULT NULL
)
RETURNS TABLE (
  booking_id uuid,
  site_id uuid,
  total_price numeric,
  price_kept boolean,
  move_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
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
  v_commission_type text;
  v_commission_value numeric(8, 2);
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
    AND daterange(b.check_in, b.check_out, '[)')
        && daterange(v_booking.check_in, v_booking.check_out, '[)');

  v_block := public._campy_booking_site_move_block_reason(v_booking, v_to_site);
  IF v_block IS NOT NULL THEN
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
      ct.name,
      c.commission_value
    INTO v_price, v_rules, v_commission_type, v_commission_value
    FROM public.sites AS s
    JOIN public.campgrounds AS c ON c.id = s.campground_id
    LEFT JOIN public.commission_types AS ct ON ct.id = c.commission_type_id
    WHERE s.id = v_to_site;

    IF v_commission_type = 'percent' THEN
      v_commission := LEAST(
        round(v_new_total * COALESCE(v_commission_value, 0) / 100.0, 2),
        999999.99
      );
    ELSIF v_commission_type = 'fixed' THEN
      v_commission := LEAST(COALESCE(v_commission_value, 0), v_new_total, 999999.99);
    ELSE
      v_commission := 0;
    END IF;

    UPDATE public.bookings AS b
    SET
      site_id = v_to_site,
      total_price = v_new_total,
      commission_amount = v_commission,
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
$$;

COMMENT ON FUNCTION public.move_booking_site(uuid, uuid, boolean, text) IS
  'Atomically move a live pending or confirmed booking to another available '
  'site in the same campground (#222). Compatibility warnings do not block. '
  'Default keeps the original total. Re-quote updates total, commission, and '
  'site price snapshots. Does not send email. Requires can_manage_campground.';

REVOKE ALL ON FUNCTION public.move_booking_site(uuid, uuid, boolean, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.move_booking_site(uuid, uuid, boolean, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.move_booking_site(uuid, uuid, boolean, text)
  TO authenticated;

COMMIT;

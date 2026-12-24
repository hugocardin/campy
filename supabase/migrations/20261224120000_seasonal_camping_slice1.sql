-- Issue 193 slice 1: seasonal schema, mutual exclusion, renewal holds.
-- Leave issue 193 open. Slice 2 (guest seasonal search and self-booking) is separate.
-- Apply after merge. Do not apply to shared/live Supabase from this PR.
-- Timestamp sits after 20261224080000_messaging_pagination.sql.
-- No installment rows are created. No Stripe calls.

BEGIN;

-- ---------------------------------------------------------------------------
-- Status + columns
-- ---------------------------------------------------------------------------

INSERT INTO public.booking_statuses (id, name)
SELECT 5, 'renewal_hold'
WHERE NOT EXISTS (
  SELECT 1
  FROM public.booking_statuses AS bs
  WHERE bs.id = 5 OR bs.name = 'renewal_hold'
);

DO $guard$
DECLARE
  v_pending integer;
  v_confirmed integer;
  v_renewal integer;
BEGIN
  SELECT id INTO v_pending FROM public.booking_statuses WHERE name = 'pending';
  SELECT id INTO v_confirmed FROM public.booking_statuses WHERE name = 'confirmed';
  SELECT id INTO v_renewal FROM public.booking_statuses WHERE name = 'renewal_hold';
  IF v_pending IS DISTINCT FROM 1
     OR v_confirmed IS DISTINCT FROM 2
     OR v_renewal IS DISTINCT FROM 5 THEN
    RAISE EXCEPTION
      'seasonal slice 1 expects pending=1 confirmed=2 renewal_hold=5, got %, %, %',
      v_pending, v_confirmed, v_renewal;
  END IF;
END;
$guard$;

ALTER TABLE public.sites
  ADD COLUMN IF NOT EXISTS stay_mode text NOT NULL DEFAULT 'nightly';

ALTER TABLE public.sites
  DROP CONSTRAINT IF EXISTS sites_stay_mode_chk;
ALTER TABLE public.sites
  ADD CONSTRAINT sites_stay_mode_chk
  CHECK (stay_mode IN ('nightly', 'seasonal', 'both'));

COMMENT ON COLUMN public.sites.stay_mode IS
  'Seasonal camping (#193): nightly | seasonal | both. Existing sites default nightly. '
  'seasonal sites are not nightly-bookable. both sites allow either stay with date exclusion.';

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS stay_type text NOT NULL DEFAULT 'nightly';

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS season_id uuid;

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_stay_type_chk;
ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_stay_type_chk
  CHECK (stay_type IN ('nightly', 'seasonal'));

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_stay_season_chk;
ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_stay_season_chk
  CHECK (
    (stay_type = 'nightly' AND season_id IS NULL)
    OR (stay_type = 'seasonal' AND season_id IS NOT NULL)
  );

COMMENT ON COLUMN public.bookings.stay_type IS
  'nightly | seasonal (#193). Nightly rows keep season_id null.';
COMMENT ON COLUMN public.bookings.season_id IS
  'campground_seasons.id for a seasonal stay or renewal hold (#193).';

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
  adult_count,
  child_ages,
  age_bands_snapshot,
  pet_count,
  pet_fee_snapshot,
  stay_type,
  season_id,
  created_at,
  updated_at
) ON TABLE public.bookings TO authenticated;

-- ---------------------------------------------------------------------------
-- Seasons, season-total rates, empty payment schedule
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.campground_seasons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campground_id uuid NOT NULL REFERENCES public.campgrounds (id) ON DELETE CASCADE,
  name text NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  renewal_deadline date,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT campground_seasons_name_chk
    CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  CONSTRAINT campground_seasons_dates_chk
    CHECK (end_date >= start_date)
);

COMMENT ON TABLE public.campground_seasons IS
  'Named seasonal windows per campground (#193). end_date is the last occupied day (inclusive). '
  'Active seasons on one campground cannot overlap.';
COMMENT ON COLUMN public.campground_seasons.end_date IS
  'Last occupied day of the season, inclusive. Nightly stays use half-open [check_in, check_out).';
COMMENT ON COLUMN public.campground_seasons.renewal_deadline IS
  'Optional. On this park-local date, unconfirmed renewal holds auto-release.';

CREATE UNIQUE INDEX IF NOT EXISTS campground_seasons_park_name_uidx
  ON public.campground_seasons (campground_id, lower(btrim(name)));

ALTER TABLE public.campground_seasons
  DROP CONSTRAINT IF EXISTS campground_seasons_active_no_overlap;
ALTER TABLE public.campground_seasons
  ADD CONSTRAINT campground_seasons_active_no_overlap
  EXCLUDE USING gist (
    campground_id WITH =,
    daterange(start_date, end_date, '[]') WITH &&
  ) WHERE (active);

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_season_id_fkey;
ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_season_id_fkey
  FOREIGN KEY (season_id) REFERENCES public.campground_seasons (id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS bookings_season_id_idx
  ON public.bookings (season_id)
  WHERE season_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.campground_season_site_type_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  season_id uuid NOT NULL REFERENCES public.campground_seasons (id) ON DELETE CASCADE,
  site_type_id integer NOT NULL REFERENCES public.site_types (id) ON DELETE RESTRICT,
  amount numeric(10, 2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT campground_season_site_type_rates_amount_chk
    CHECK (amount >= 0 AND amount <> 'NaN'::numeric),
  CONSTRAINT campground_season_site_type_rates_uniq
    UNIQUE (season_id, site_type_id)
);

COMMENT ON TABLE public.campground_season_site_type_rates IS
  'Season-total rate for a site type (#193). Separate from sites.pricing_rules nightly season amounts.';

CREATE TABLE IF NOT EXISTS public.campground_season_site_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  season_id uuid NOT NULL REFERENCES public.campground_seasons (id) ON DELETE CASCADE,
  site_id uuid NOT NULL REFERENCES public.sites (id) ON DELETE CASCADE,
  amount numeric(10, 2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT campground_season_site_rates_amount_chk
    CHECK (amount >= 0 AND amount <> 'NaN'::numeric),
  CONSTRAINT campground_season_site_rates_uniq
    UNIQUE (season_id, site_id)
);

COMMENT ON TABLE public.campground_season_site_rates IS
  'Optional per-site season-total override (#193). Wins over the site-type rate.';

CREATE TABLE IF NOT EXISTS public.booking_payment_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.bookings (id) ON DELETE CASCADE,
  due_date date NOT NULL,
  amount numeric(10, 2) NOT NULL,
  status text NOT NULL DEFAULT 'scheduled',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT booking_payment_schedules_amount_chk
    CHECK (amount >= 0 AND amount <> 'NaN'::numeric),
  CONSTRAINT booking_payment_schedules_status_chk
    CHECK (status IN ('scheduled', 'due', 'paid', 'cancelled'))
);

COMMENT ON TABLE public.booking_payment_schedules IS
  'Phase F installment rows (#193). Slice 1 creates the empty table only. No Stripe charges.';

CREATE INDEX IF NOT EXISTS booking_payment_schedules_booking_id_idx
  ON public.booking_payment_schedules (booking_id);

-- ---------------------------------------------------------------------------
-- Overlap: pending, confirmed, and renewal holds occupy the site
-- ---------------------------------------------------------------------------

LOCK TABLE public.bookings IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE public.bookings DROP CONSTRAINT IF EXISTS bookings_no_overlap;
ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_no_overlap
  EXCLUDE USING gist (
    site_id WITH =,
    daterange(check_in, check_out, '[)') WITH &&
  ) WHERE (status_id = ANY (ARRAY[1, 2, 5]));

COMMENT ON CONSTRAINT bookings_no_overlap ON public.bookings IS
  'No overlapping pending/confirmed/renewal_hold stays on the same site (#80/#193). '
  'Half-open daterange [check_in, check_out). Seasonal stays store check_out = end_date + 1.';

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.campground_local_date(p_campground_id uuid)
RETURNS date
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT (timezone(c.timezone, now()))::date
  FROM public.campgrounds AS c
  WHERE c.id = p_campground_id;
$$;

REVOKE ALL ON FUNCTION public.campground_local_date(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.seasonal_renewal_hold_is_live(p_booking_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.bookings AS b
    JOIN public.booking_statuses AS bs ON bs.id = b.status_id
    JOIN public.campground_seasons AS se ON se.id = b.season_id
    WHERE b.id = p_booking_id
      AND bs.name = 'renewal_hold'
      AND (
        se.renewal_deadline IS NULL
        OR public.campground_local_date(se.campground_id) < se.renewal_deadline
      )
  );
$$;

REVOKE ALL ON FUNCTION public.seasonal_renewal_hold_is_live(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.seasonal_effective_rate(
  p_season_id uuid,
  p_site_id uuid
)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(
    (
      SELECT r.amount
      FROM public.campground_season_site_rates AS r
      WHERE r.season_id = p_season_id
        AND r.site_id = p_site_id
    ),
    (
      SELECT tr.amount
      FROM public.sites AS s
      JOIN public.campground_season_site_type_rates AS tr
        ON tr.season_id = p_season_id
       AND tr.site_type_id = s.site_type_id
      WHERE s.id = p_site_id
    )
  );
$$;

REVOKE ALL ON FUNCTION public.seasonal_effective_rate(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.seasonal_effective_rate(uuid, uuid)
  TO service_role;

CREATE OR REPLACE FUNCTION public.release_expired_seasonal_renewal_holds(
  p_limit integer DEFAULT 500
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cancelled integer;
  v_limit integer;
  v_count integer := 0;
BEGIN
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 500), 1), 5000);
  SELECT id INTO v_cancelled
  FROM public.booking_statuses
  WHERE name = 'cancelled';
  IF v_cancelled IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing cancelled'
      USING ERRCODE = 'P0001';
  END IF;

  WITH doomed AS (
    SELECT b.id
    FROM public.bookings AS b
    JOIN public.booking_statuses AS bs ON bs.id = b.status_id
    JOIN public.campground_seasons AS se ON se.id = b.season_id
    WHERE bs.name = 'renewal_hold'
      AND se.renewal_deadline IS NOT NULL
      AND public.campground_local_date(se.campground_id) >= se.renewal_deadline
    ORDER BY b.id
    LIMIT v_limit
    FOR UPDATE OF b SKIP LOCKED
  )
  UPDATE public.bookings AS b
  SET
    status_id = v_cancelled,
    hold_expires_at = NULL,
    updated_at = clock_timestamp()
  FROM doomed
  WHERE b.id = doomed.id;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.release_expired_seasonal_renewal_holds(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.release_expired_seasonal_renewal_holds(integer)
  TO service_role;

CREATE OR REPLACE FUNCTION public.release_expired_seasonal_renewal_holds_for_site(
  p_site_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cancelled integer;
BEGIN
  SELECT id INTO v_cancelled
  FROM public.booking_statuses
  WHERE name = 'cancelled';
  IF v_cancelled IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.bookings AS b
  SET
    status_id = v_cancelled,
    hold_expires_at = NULL,
    updated_at = clock_timestamp()
  FROM public.booking_statuses AS bs,
       public.campground_seasons AS se
  WHERE b.site_id = p_site_id
    AND bs.id = b.status_id
    AND bs.name = 'renewal_hold'
    AND se.id = b.season_id
    AND se.renewal_deadline IS NOT NULL
    AND public.campground_local_date(se.campground_id) >= se.renewal_deadline;
END;
$$;

REVOKE ALL ON FUNCTION public.release_expired_seasonal_renewal_holds_for_site(uuid)
  FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Rate / season integrity
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.campground_season_site_rates_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_season_park uuid;
  v_site_park uuid;
BEGIN
  SELECT campground_id INTO v_season_park
  FROM public.campground_seasons
  WHERE id = NEW.season_id;
  SELECT campground_id INTO v_site_park
  FROM public.sites
  WHERE id = NEW.site_id;
  IF v_season_park IS NULL OR v_site_park IS NULL OR v_season_park <> v_site_park THEN
    RAISE EXCEPTION 'season site rate must belong to the season campground'
      USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.campground_season_site_rates_guard() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_campground_season_site_rates_guard
  ON public.campground_season_site_rates;
CREATE TRIGGER trg_campground_season_site_rates_guard
  BEFORE INSERT OR UPDATE ON public.campground_season_site_rates
  FOR EACH ROW
  EXECUTE FUNCTION public.campground_season_site_rates_guard();

CREATE OR REPLACE FUNCTION public.campground_seasons_guard_booked_dates()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  NEW.name := btrim(NEW.name);
  NEW.updated_at := clock_timestamp();
  IF TG_OP = 'UPDATE'
     AND (
       NEW.start_date IS DISTINCT FROM OLD.start_date
       OR NEW.end_date IS DISTINCT FROM OLD.end_date
     )
     AND EXISTS (
       SELECT 1
       FROM public.bookings AS b
       JOIN public.booking_statuses AS bs ON bs.id = b.status_id
       WHERE b.season_id = NEW.id
         AND bs.name IN ('pending', 'confirmed', 'renewal_hold')
     ) THEN
    RAISE EXCEPTION 'season dates cannot change while seasonal stays or renewal holds exist'
      USING ERRCODE = '23514',
            DETAIL = 'season_dates_locked';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.campground_seasons_guard_booked_dates() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_campground_seasons_guard ON public.campground_seasons;
CREATE TRIGGER trg_campground_seasons_guard
  BEFORE INSERT OR UPDATE ON public.campground_seasons
  FOR EACH ROW
  EXECUTE FUNCTION public.campground_seasons_guard_booked_dates();

-- ---------------------------------------------------------------------------
-- Booking guards
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.bookings_seasonal_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_mode text;
  v_site_park uuid;
  v_season public.campground_seasons%ROWTYPE;
  v_status text;
BEGIN
  SELECT bs.name INTO v_status
  FROM public.booking_statuses AS bs
  WHERE bs.id = NEW.status_id;

  -- Release on the way into a live stay only. Cancelling a hold must not
  -- re-enter the release update (that recurses through this trigger).
  IF NEW.site_id IS NOT NULL
     AND v_status IN ('pending', 'confirmed', 'renewal_hold') THEN
    PERFORM public.release_expired_seasonal_renewal_holds_for_site(NEW.site_id);
  END IF;

  SELECT s.stay_mode, s.campground_id
    INTO v_mode, v_site_park
  FROM public.sites AS s
  WHERE s.id = NEW.site_id;

  IF NEW.stay_type = 'nightly' THEN
    IF NEW.season_id IS NOT NULL THEN
      RAISE EXCEPTION 'nightly booking cannot reference a season'
        USING ERRCODE = '23514', DETAIL = 'nightly_season';
    END IF;
    IF v_mode = 'seasonal'
       AND v_status IN ('pending', 'confirmed', 'renewal_hold') THEN
      RAISE EXCEPTION 'site is seasonal-only'
        USING ERRCODE = '22023', DETAIL = 'seasonal_only_site';
    END IF;
    IF v_status = 'renewal_hold' THEN
      RAISE EXCEPTION 'nightly booking cannot be a renewal hold'
        USING ERRCODE = '22023', DETAIL = 'nightly_renewal_hold';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.stay_type <> 'seasonal' OR NEW.season_id IS NULL THEN
    RAISE EXCEPTION 'seasonal booking requires season_id'
      USING ERRCODE = '23514', DETAIL = 'season_required';
  END IF;

  -- Cancelling or refunding must still work after the site is switched back
  -- to nightly. Only a live seasonal stay requires a seasonal-eligible site.
  IF v_status IN ('pending', 'confirmed', 'renewal_hold')
     AND (v_mode IS NULL OR v_mode NOT IN ('seasonal', 'both')) THEN
    RAISE EXCEPTION 'site is not seasonal-eligible'
      USING ERRCODE = '22023', DETAIL = 'site_not_seasonal';
  END IF;

  SELECT * INTO v_season
  FROM public.campground_seasons
  WHERE id = NEW.season_id;

  IF NOT FOUND OR v_season.campground_id IS DISTINCT FROM v_site_park THEN
    RAISE EXCEPTION 'season does not belong to the site campground'
      USING ERRCODE = '23514', DETAIL = 'season_park_mismatch';
  END IF;

  IF NEW.check_in IS DISTINCT FROM v_season.start_date
     OR NEW.check_out IS DISTINCT FROM (v_season.end_date + 1) THEN
    RAISE EXCEPTION 'seasonal stay must cover the inclusive season dates'
      USING ERRCODE = '23514', DETAIL = 'season_dates';
  END IF;

  IF v_status = 'renewal_hold' THEN
    NEW.hold_expires_at := NULL;
    NEW.pending_since := NULL;
  END IF;

  IF TG_OP = 'INSERT'
     AND v_status IN ('pending', 'confirmed', 'renewal_hold')
     AND v_season.active IS NOT TRUE THEN
    RAISE EXCEPTION 'season is not active'
      USING ERRCODE = '22023', DETAIL = 'season_inactive';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.bookings_seasonal_guard() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_bookings_05_seasonal_guard ON public.bookings;
CREATE TRIGGER trg_bookings_05_seasonal_guard
  BEFORE INSERT OR UPDATE OF site_id, check_in, check_out, status_id, stay_type, season_id
  ON public.bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.bookings_seasonal_guard();

CREATE OR REPLACE FUNCTION public.bookings_refuse_blocked_dates()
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

  PERFORM public._campy_lock_site_availability(NEW.site_id);

  IF public.site_dates_blocked(NEW.site_id, NEW.check_in, NEW.check_out) THEN
    RAISE EXCEPTION
      'bookings conflict with site_availability_blocks (site_dates_blocked)'
      USING ERRCODE = 'U0004',
            HINT = 'Choose dates that are not owner-blocked.';
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.bookings_refuse_blocked_dates() IS
  'BEFORE INSERT/UPDATE on bookings: pending/confirmed/renewal_hold stays cannot overlap '
  'site_availability_blocks (U0004 → DB_DATES_UNAVAILABLE). Skips invalid date '
  'ranges so bookings_dates_chk can raise. Locks site first (#86/#193).';

CREATE OR REPLACE FUNCTION public.site_availability_blocks_refuse_live_bookings()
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
  PERFORM public._campy_lock_site_availability(NEW.site_id);
  PERFORM public.release_expired_seasonal_renewal_holds_for_site(NEW.site_id);

  v_pending := public._campy_booking_status_id('pending');
  v_confirmed := public._campy_booking_status_id('confirmed');
  v_renewal := public._campy_booking_status_id('renewal_hold');

  IF EXISTS (
    SELECT 1
    FROM public.bookings AS b
    WHERE b.site_id = NEW.site_id
      AND b.status_id IN (v_pending, v_confirmed, v_renewal)
      AND daterange(b.check_in, b.check_out, '[)')
          && daterange(NEW.starts_on, NEW.ends_on, '[)')
      AND (
        b.status_id IS DISTINCT FROM v_renewal
        OR public.seasonal_renewal_hold_is_live(b.id)
      )
  ) THEN
    RAISE EXCEPTION
      'site_availability_blocks overlaps pending/confirmed booking'
      USING ERRCODE = 'U0003',
            HINT = 'Cancel or adjust overlapping bookings before blocking these nights.';
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.site_availability_blocks_refuse_live_bookings() IS
  'BEFORE INSERT/UPDATE on site_availability_blocks: refuse ranges that overlap '
  'pending/confirmed bookings or live renewal holds (U0003). '
  'Takes _campy_lock_site_availability (#86/#193).';

-- ---------------------------------------------------------------------------
-- Nightly availability helper
-- ---------------------------------------------------------------------------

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
        AND s.stay_mode IS DISTINCT FROM 'seasonal'
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.bookings AS b
      WHERE b.site_id = p_site_id
        AND b.status_id IN (1, 2, 5)
        AND daterange(b.check_in, b.check_out, '[)')
            && daterange(p_check_in, p_check_out, '[)')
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
$$;

COMMENT ON FUNCTION search_private.site_stay_is_free(uuid, date, date) IS
  'D8/#193: true when site belongs to an active park, is not seasonal-only, and is free of '
  'live pending/confirmed bookings, live renewal holds, and availability blocks for '
  'half-open [check_in, check_out). SECURITY DEFINER; boolean only. '
  'status_id IN (1, 2, 5) matches bookings_no_overlap.';

-- ---------------------------------------------------------------------------
-- Renewal RPCs
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rollover_seasonal_renewals(
  p_campground_id uuid,
  p_target_season_id uuid
)
RETURNS TABLE (
  source_booking_id uuid,
  renewal_booking_id uuid,
  site_id uuid,
  outcome text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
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
        AND daterange(existing.check_in, existing.check_out, '[)')
            && daterange(v_target.start_date, v_target.end_date + 1, '[)')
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
    END;
    RETURN NEXT;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.rollover_seasonal_renewals(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rollover_seasonal_renewals(uuid, uuid)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.confirm_seasonal_renewal(p_booking_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_booking public.bookings%ROWTYPE;
  v_park uuid;
  v_confirmed integer;
BEGIN
  SELECT * INTO v_booking
  FROM public.bookings
  WHERE id = p_booking_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'booking not found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT s.campground_id INTO v_park
  FROM public.sites AS s
  WHERE s.id = v_booking.site_id;

  IF v_park IS NULL OR NOT public.can_manage_campground(v_park) THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  PERFORM public.release_expired_seasonal_renewal_holds_for_site(v_booking.site_id);

  SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id;
  IF v_booking.stay_type <> 'seasonal'
     OR v_booking.status_id IS DISTINCT FROM (
       SELECT id FROM public.booking_statuses WHERE name = 'renewal_hold'
     ) THEN
    RAISE EXCEPTION 'booking is not an open renewal hold'
      USING ERRCODE = '22023', DETAIL = 'not_renewal_hold';
  END IF;

  IF NOT public.seasonal_renewal_hold_is_live(p_booking_id) THEN
    RAISE EXCEPTION 'renewal hold is no longer live'
      USING ERRCODE = '22023', DETAIL = 'renewal_expired';
  END IF;

  SELECT id INTO v_confirmed FROM public.booking_statuses WHERE name = 'confirmed';
  UPDATE public.bookings
  SET
    status_id = v_confirmed,
    hold_expires_at = NULL,
    updated_at = clock_timestamp()
  WHERE id = p_booking_id;

  RETURN p_booking_id;
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_seasonal_renewal(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.confirm_seasonal_renewal(uuid)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.release_seasonal_renewal(p_booking_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_booking public.bookings%ROWTYPE;
  v_park uuid;
  v_cancelled integer;
  v_renewal integer;
BEGIN
  SELECT * INTO v_booking
  FROM public.bookings
  WHERE id = p_booking_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'booking not found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT s.campground_id INTO v_park
  FROM public.sites AS s
  WHERE s.id = v_booking.site_id;

  IF v_park IS NULL OR NOT public.can_manage_campground(v_park) THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_renewal FROM public.booking_statuses WHERE name = 'renewal_hold';
  SELECT id INTO v_cancelled FROM public.booking_statuses WHERE name = 'cancelled';

  IF v_booking.stay_type <> 'seasonal'
     OR v_booking.status_id IS DISTINCT FROM v_renewal THEN
    RAISE EXCEPTION 'booking is not an open renewal hold'
      USING ERRCODE = '22023', DETAIL = 'not_renewal_hold';
  END IF;

  UPDATE public.bookings
  SET
    status_id = v_cancelled,
    hold_expires_at = NULL,
    updated_at = clock_timestamp()
  WHERE id = p_booking_id;

  RETURN p_booking_id;
END;
$$;

REVOKE ALL ON FUNCTION public.release_seasonal_renewal(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.release_seasonal_renewal(uuid)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.list_seasonal_roster(p_season_id uuid)
RETURNS TABLE (
  booking_id uuid,
  site_id uuid,
  site_name text,
  guest_user_id uuid,
  guest_name text,
  status_name text,
  total_price numeric,
  check_in date,
  check_out date
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_park uuid;
BEGIN
  SELECT campground_id INTO v_park
  FROM public.campground_seasons
  WHERE id = p_season_id;
  IF v_park IS NULL THEN
    RAISE EXCEPTION 'season not found'
      USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.can_manage_campground(v_park) THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    b.id,
    b.site_id,
    s.name,
    b.user_id,
    p.full_name,
    bs.name,
    b.total_price,
    b.check_in,
    b.check_out
  FROM public.bookings AS b
  JOIN public.sites AS s ON s.id = b.site_id
  JOIN public.booking_statuses AS bs ON bs.id = b.status_id
  LEFT JOIN public.profiles AS p ON p.id = b.user_id
  WHERE b.season_id = p_season_id
    AND b.stay_type = 'seasonal'
    AND (
      bs.name = 'confirmed'
      OR (
        bs.name = 'pending'
        AND (b.hold_expires_at IS NULL OR b.hold_expires_at > now())
      )
      OR (
        bs.name = 'renewal_hold'
        AND public.seasonal_renewal_hold_is_live(b.id)
      )
    )
  ORDER BY s.name, b.id;
END;
$$;

REVOKE ALL ON FUNCTION public.list_seasonal_roster(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_seasonal_roster(uuid)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------

ALTER TABLE public.campground_seasons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campground_season_site_type_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campground_season_site_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_payment_schedules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS campground_seasons_park_ops ON public.campground_seasons;
CREATE POLICY campground_seasons_park_ops
  ON public.campground_seasons
  FOR ALL
  TO authenticated
  USING ((SELECT public.can_manage_campground(campground_id)))
  WITH CHECK ((SELECT public.can_manage_campground(campground_id)));

DROP POLICY IF EXISTS campground_season_site_type_rates_park_ops
  ON public.campground_season_site_type_rates;
CREATE POLICY campground_season_site_type_rates_park_ops
  ON public.campground_season_site_type_rates
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.campground_seasons AS se
      WHERE se.id = season_id
        AND public.can_manage_campground(se.campground_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.campground_seasons AS se
      WHERE se.id = season_id
        AND public.can_manage_campground(se.campground_id)
    )
  );

DROP POLICY IF EXISTS campground_season_site_rates_park_ops
  ON public.campground_season_site_rates;
CREATE POLICY campground_season_site_rates_park_ops
  ON public.campground_season_site_rates
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.campground_seasons AS se
      WHERE se.id = season_id
        AND public.can_manage_campground(se.campground_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.campground_seasons AS se
      WHERE se.id = season_id
        AND public.can_manage_campground(se.campground_id)
    )
  );

DROP POLICY IF EXISTS booking_payment_schedules_select_own
  ON public.booking_payment_schedules;
CREATE POLICY booking_payment_schedules_select_own
  ON public.booking_payment_schedules
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.bookings AS b
      WHERE b.id = booking_id
        AND b.user_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS booking_payment_schedules_select_park_ops
  ON public.booking_payment_schedules;
CREATE POLICY booking_payment_schedules_select_park_ops
  ON public.booking_payment_schedules
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.bookings AS b
      JOIN public.sites AS s ON s.id = b.site_id
      WHERE b.id = booking_id
        AND public.can_manage_campground(s.campground_id)
    )
  );

REVOKE ALL ON TABLE public.campground_seasons FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.campground_season_site_type_rates FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.campground_season_site_rates FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.booking_payment_schedules FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.campground_seasons TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.campground_season_site_type_rates TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.campground_season_site_rates TO authenticated;
GRANT SELECT ON TABLE public.booking_payment_schedules TO authenticated;

GRANT ALL ON TABLE public.campground_seasons TO service_role;
GRANT ALL ON TABLE public.campground_season_site_type_rates TO service_role;
GRANT ALL ON TABLE public.campground_season_site_rates TO service_role;
GRANT ALL ON TABLE public.booking_payment_schedules TO service_role;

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
  v_renewal_id integer;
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

  SELECT bs.id INTO v_renewal_id
  FROM public.booking_statuses AS bs
  WHERE bs.name = 'renewal_hold';

  IF v_confirmed_id IS NULL OR v_pending_id IS NULL OR v_renewal_id IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing confirmed/pending/renewal_hold'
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
          WHEN (
            b.status_id = v_pending_id
            AND (b.hold_expires_at IS NULL OR b.hold_expires_at > now())
          ) OR (
            b.status_id = v_renewal_id
            AND public.seasonal_renewal_hold_is_live(b.id)
          )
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
              WHEN b.check_in >= p_from AND b.check_out <= p_to THEN
                b.total_price
              WHEN b.stay_type = 'seasonal' THEN
                b.total_price
                  * (
                    GREATEST(
                      0,
                      LEAST(b.check_out, p_to) - GREATEST(b.check_in, p_from)
                    )::numeric
                    / (b.check_out - b.check_in)::numeric
                  )
              ELSE
                (
                  SELECT
                    CASE
                      WHEN priced.stay_total IS NULL OR priced.stay_total <= 0 THEN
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
                        COALESCE(b.price_base_snapshot, s.price_per_night_base),
                        COALESCE(
                          b.pricing_rules_snapshot,
                          s.pricing_rules,
                          '{}'::jsonb
                        ),
                        b.check_in,
                        b.check_out,
                        b.guest_count::integer,
                        b.adult_count::integer,
                        b.child_ages,
                        b.age_bands_snapshot,
                        b.pet_count::integer,
                        CASE
                          WHEN b.pet_fee_snapshot IS NULL THEN 0
                          ELSE coalesce((b.pet_fee_snapshot ->> 'pet_fee_amount')::numeric, 0)
                        END,
                        CASE
                          WHEN b.pet_fee_snapshot IS NULL THEN 'per_night'
                          ELSE coalesce(b.pet_fee_snapshot ->> 'pet_fee_mode', 'per_night')
                        END
                      ) AS stay_total,
                      (
                        public.site_stay_total_price(
                          COALESCE(b.price_base_snapshot, s.price_per_night_base),
                          COALESCE(
                            b.pricing_rules_snapshot,
                            s.pricing_rules,
                            '{}'::jsonb
                          ),
                          GREATEST(b.check_in, p_from),
                          LEAST(b.check_out, p_to),
                          b.guest_count::integer,
                          b.adult_count::integer,
                          b.child_ages,
                          b.age_bands_snapshot,
                          b.pet_count::integer,
                          CASE
                            WHEN b.pet_fee_snapshot IS NULL THEN 0
                            WHEN coalesce(b.pet_fee_snapshot ->> 'pet_fee_mode', 'per_night') = 'per_stay'
                              THEN 0
                            ELSE coalesce((b.pet_fee_snapshot ->> 'pet_fee_amount')::numeric, 0)
                          END,
                          'per_night'
                        )
                        + CASE
                            WHEN b.pet_fee_snapshot IS NOT NULL
                             AND coalesce(b.pet_fee_snapshot ->> 'pet_fee_mode', 'per_night') = 'per_stay'
                             AND (b.check_out - b.check_in) > 0
                            THEN round(
                              public.stay_pet_fee_total(
                                b.pet_count::integer,
                                coalesce((b.pet_fee_snapshot ->> 'pet_fee_amount')::numeric, 0),
                                'per_stay',
                                b.check_out - b.check_in
                              )
                              * (
                                GREATEST(
                                  0,
                                  LEAST(b.check_out, p_to) - GREATEST(b.check_in, p_from)
                                )::numeric
                                / (b.check_out - b.check_in)::numeric
                              ),
                              2
                            )
                            ELSE 0
                          END
                      ) AS overlap_priced
                  ) AS priced
                )
            END
          ELSE 0
        END
      ), 0) AS revenue
    FROM public.bookings AS b
    WHERE b.site_id = s.id
      AND b.status_id IN (v_confirmed_id, v_pending_id, v_renewal_id)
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
  'Confirmed revenue: fully-inside stays = total_price; edge stays attributed via '
  'booking snapshots including adult_count, child_ages, age_bands_snapshot, '
  'pet_count, and pet_fee_snapshot so child and pet fees stay frozen. '
  'Legacy rows without party snapshots fall back to guest_count as adults. '
  'Requires can_manage_campground. Cap 366. Live renewal holds count as pending site-nights (#193). '
  'Partial-window seasonal revenue is a linear share of the season total.';

-- Bulk availability preview still treated only pending/confirmed stays as
-- booking conflicts. A live renewal hold must show up here so apply does not
-- fail later with a raw U0003 from site_availability_blocks_refuse_live_bookings.
CREATE OR REPLACE FUNCTION public._campy_preview_bulk_availability(
  p_campground_id uuid,
  p_ops jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_invalid jsonb := '[]'::jsonb;
  v_changes jsonb := '[]'::jsonb;
  v_conflicts jsonb := '[]'::jsonb;
  v_row jsonb;
  v_index integer := 0;
  v_op text;
  v_site_id uuid;
  v_block_id uuid;
  v_site_name text;
  v_starts date;
  v_ends date;
  v_note text;
  v_old_starts date;
  v_old_ends date;
  v_old_note text;
  v_pending integer;
  v_confirmed integer;
  v_renewal integer;
  v_count integer;
  v_seen_blocks uuid[] := ARRAY[]::uuid[];
  rec record;
  v_batch_starts date[] := ARRAY[]::date[];
  v_batch_ends date[] := ARRAY[]::date[];
  v_batch_sites uuid[] := ARRAY[]::uuid[];
  v_batch_blocks uuid[] := ARRAY[]::uuid[];
  v_batch_ops text[] := ARRAY[]::text[];
  v_batch_indices integer[] := ARRAY[]::integer[];
  v_i integer;
  v_j integer;
  v_replaced_blocks uuid[] := ARRAY[]::uuid[];
  v_change jsonb;
BEGIN
  PERFORM public._campy_require_managed_campground(p_campground_id);

  SELECT public._campy_booking_status_id('pending') INTO v_pending;
  SELECT public._campy_booking_status_id('confirmed') INTO v_confirmed;
  SELECT public._campy_booking_status_id('renewal_hold') INTO v_renewal;

  IF p_ops IS NULL OR jsonb_typeof(p_ops) IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'campground_id', p_campground_id,
      'action_type', 'bulk_availability_blocks',
      'changes', '[]'::jsonb,
      'invalid', jsonb_build_array(
        public._campy_bulk_invalid(NULL, 'ops_must_be_array')
      ),
      'conflicts', '[]'::jsonb
    );
  END IF;

  v_count := jsonb_array_length(p_ops);
  IF v_count < 1 OR v_count > 200 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'campground_id', p_campground_id,
      'action_type', 'bulk_availability_blocks',
      'changes', '[]'::jsonb,
      'invalid', jsonb_build_array(
        public._campy_bulk_invalid(NULL, 'row_count')
      ),
      'conflicts', '[]'::jsonb
    );
  END IF;

  FOR v_row IN SELECT e.value FROM jsonb_array_elements(p_ops) AS e
  LOOP
    v_op := NULL;
    v_site_id := NULL;
    v_block_id := NULL;
    v_site_name := NULL;
    v_starts := NULL;
    v_ends := NULL;
    v_note := NULL;
    v_old_starts := NULL;
    v_old_ends := NULL;
    v_old_note := NULL;

    IF jsonb_typeof(v_row) IS DISTINCT FROM 'object' THEN
      v_invalid := v_invalid || jsonb_build_array(
        public._campy_bulk_invalid(v_index, 'row_must_be_object')
      );
      v_index := v_index + 1;
      CONTINUE;
    END IF;

    v_op := v_row->>'op';
    IF v_op IS NULL OR v_op NOT IN ('create', 'update', 'delete') THEN
      v_invalid := v_invalid || jsonb_build_array(
        public._campy_bulk_invalid(v_index, 'invalid_op')
      );
      v_index := v_index + 1;
      CONTINUE;
    END IF;

    IF v_op IN ('update', 'delete') THEN
      BEGIN
        v_block_id := (v_row->>'block_id')::uuid;
      EXCEPTION
        WHEN invalid_text_representation THEN
          v_block_id := NULL;
      END;
      IF v_block_id IS NULL THEN
        v_invalid := v_invalid || jsonb_build_array(
          public._campy_bulk_invalid(v_index, 'invalid_block_id')
        );
        v_index := v_index + 1;
        CONTINUE;
      END IF;
      IF v_block_id = ANY (v_seen_blocks) THEN
        v_invalid := v_invalid || jsonb_build_array(
          public._campy_bulk_invalid(v_index, 'duplicate_block_id', NULL, v_block_id)
        );
        v_index := v_index + 1;
        CONTINUE;
      END IF;
      v_seen_blocks := v_seen_blocks || v_block_id;

      SELECT b.site_id, s.name, b.starts_on, b.ends_on, b.note
        INTO v_site_id, v_site_name, v_old_starts, v_old_ends, v_old_note
      FROM public.site_availability_blocks AS b
      INNER JOIN public.sites AS s ON s.id = b.site_id
      WHERE b.id = v_block_id
        AND s.campground_id = p_campground_id;

      IF NOT FOUND THEN
        IF EXISTS (
          SELECT 1 FROM public.site_availability_blocks AS b WHERE b.id = v_block_id
        ) THEN
          v_invalid := v_invalid || jsonb_build_array(
            public._campy_bulk_invalid(v_index, 'cross_campground', NULL, v_block_id)
          );
        ELSE
          v_invalid := v_invalid || jsonb_build_array(
            public._campy_bulk_invalid(v_index, 'block_not_found', NULL, v_block_id)
          );
        END IF;
        v_index := v_index + 1;
        CONTINUE;
      END IF;
    END IF;

    IF v_op = 'create' THEN
      BEGIN
        v_site_id := (v_row->>'site_id')::uuid;
      EXCEPTION
        WHEN invalid_text_representation THEN
          v_site_id := NULL;
      END;
      IF v_site_id IS NULL THEN
        v_invalid := v_invalid || jsonb_build_array(
          public._campy_bulk_invalid(v_index, 'invalid_site_id')
        );
        v_index := v_index + 1;
        CONTINUE;
      END IF;

      SELECT s.name INTO v_site_name
      FROM public.sites AS s
      WHERE s.id = v_site_id
        AND s.campground_id = p_campground_id;

      IF NOT FOUND THEN
        IF EXISTS (SELECT 1 FROM public.sites AS s WHERE s.id = v_site_id) THEN
          v_invalid := v_invalid || jsonb_build_array(
            public._campy_bulk_invalid(v_index, 'cross_campground', v_site_id)
          );
        ELSE
          v_invalid := v_invalid || jsonb_build_array(
            public._campy_bulk_invalid(v_index, 'site_not_found', v_site_id)
          );
        END IF;
        v_index := v_index + 1;
        CONTINUE;
      END IF;
    END IF;

    IF v_op IN ('create', 'update') THEN
      BEGIN
        IF (v_row->>'starts_on') IS NULL
           OR (v_row->>'starts_on') !~ '^\d{4}-\d{2}-\d{2}$' THEN
          RAISE EXCEPTION 'bad start';
        END IF;
        v_starts := (v_row->>'starts_on')::date;
      EXCEPTION
        WHEN OTHERS THEN
          v_invalid := v_invalid || jsonb_build_array(
            public._campy_bulk_invalid(v_index, 'invalid_start', v_site_id, v_block_id)
          );
          v_index := v_index + 1;
          CONTINUE;
      END;

      BEGIN
        IF (v_row->>'ends_on') IS NULL
           OR (v_row->>'ends_on') !~ '^\d{4}-\d{2}-\d{2}$' THEN
          RAISE EXCEPTION 'bad end';
        END IF;
        v_ends := (v_row->>'ends_on')::date;
      EXCEPTION
        WHEN OTHERS THEN
          v_invalid := v_invalid || jsonb_build_array(
            public._campy_bulk_invalid(v_index, 'invalid_end', v_site_id, v_block_id)
          );
          v_index := v_index + 1;
          CONTINUE;
      END;

      IF v_ends <= v_starts THEN
        v_invalid := v_invalid || jsonb_build_array(
          public._campy_bulk_invalid(v_index, 'range', v_site_id, v_block_id)
        );
        v_index := v_index + 1;
        CONTINUE;
      END IF;

      IF (v_ends - v_starts) > 1096 THEN
        v_invalid := v_invalid || jsonb_build_array(
          public._campy_bulk_invalid(v_index, 'too_long', v_site_id, v_block_id)
        );
        v_index := v_index + 1;
        CONTINUE;
      END IF;

      IF v_row ? 'note' THEN
        IF jsonb_typeof(v_row->'note') = 'null' THEN
          v_note := NULL;
        ELSIF jsonb_typeof(v_row->'note') IS DISTINCT FROM 'string' THEN
          v_invalid := v_invalid || jsonb_build_array(
            public._campy_bulk_invalid(v_index, 'invalid_note', v_site_id, v_block_id)
          );
          v_index := v_index + 1;
          CONTINUE;
        ELSE
          v_note := btrim(v_row->>'note');
          IF v_note = '' THEN
            v_note := NULL;
          ELSIF char_length(v_note) > 500 OR v_note ~ '[[:cntrl:]]'::text THEN
            v_invalid := v_invalid || jsonb_build_array(
              public._campy_bulk_invalid(v_index, 'invalid_note', v_site_id, v_block_id)
            );
            v_index := v_index + 1;
            CONTINUE;
          END IF;
        END IF;
      ELSIF v_op = 'update' THEN
        v_note := v_old_note;
      END IF;
    END IF;

    -- Only fully validated update/delete rows hide their current range.
    IF v_op IN ('update', 'delete') THEN
      v_replaced_blocks := v_replaced_blocks || v_block_id;
    END IF;

    v_batch_ops := v_batch_ops || v_op;
    v_batch_sites := v_batch_sites || v_site_id;
    v_batch_blocks := v_batch_blocks || v_block_id;
    v_batch_starts := v_batch_starts || v_starts;
    v_batch_ends := v_batch_ends || v_ends;
    v_batch_indices := v_batch_indices || v_index;

    v_changes := v_changes || jsonb_build_array(
      jsonb_strip_nulls(
        jsonb_build_object(
          'index', v_index,
          'op', v_op,
          'site_id', v_site_id,
          'site_name', v_site_name,
          'block_id', v_block_id,
          'old_starts_on', v_old_starts,
          'old_ends_on', v_old_ends,
          'old_note', v_old_note,
          'new_starts_on', CASE WHEN v_op = 'delete' THEN NULL ELSE v_starts END,
          'new_ends_on', CASE WHEN v_op = 'delete' THEN NULL ELSE v_ends END,
          'new_note', CASE WHEN v_op = 'delete' THEN NULL ELSE v_note END
        )
      )
    );

    v_index := v_index + 1;
  END LOOP;

  -- Overlap checks run after validation so only successful update/delete
  -- rows are excluded from the existing-block scan.
  FOR v_change IN
    SELECT e.value FROM jsonb_array_elements(v_changes) AS e
  LOOP
    IF v_change->>'op' NOT IN ('create', 'update') THEN
      CONTINUE;
    END IF;
    v_site_id := (v_change->>'site_id')::uuid;
    v_site_name := v_change->>'site_name';
    v_starts := (v_change->>'new_starts_on')::date;
    v_ends := (v_change->>'new_ends_on')::date;
    v_index := (v_change->>'index')::integer;

    IF EXISTS (
      SELECT 1
      FROM public.site_availability_blocks AS b
      WHERE b.site_id = v_site_id
        AND NOT (b.id = ANY (v_replaced_blocks))
        AND daterange(b.starts_on, b.ends_on, '[)')
            && daterange(v_starts, v_ends, '[)')
    ) THEN
      v_conflicts := v_conflicts || jsonb_build_array(
        jsonb_build_object(
          'kind', 'block',
          'index', v_index,
          'site_id', v_site_id,
          'site_name', v_site_name,
          'starts_on', v_starts,
          'ends_on', v_ends
        )
      );
    END IF;

    FOR rec IN
      SELECT b.id, bs.name AS status_name, b.check_in, b.check_out
      FROM public.bookings AS b
      INNER JOIN public.booking_statuses AS bs ON bs.id = b.status_id
      WHERE b.site_id = v_site_id
        AND b.status_id IN (v_pending, v_confirmed, v_renewal)
        AND daterange(b.check_in, b.check_out, '[)')
            && daterange(v_starts, v_ends, '[)')
        AND (
          b.status_id IS DISTINCT FROM v_renewal
          OR public.seasonal_renewal_hold_is_live(b.id)
        )
    LOOP
      v_conflicts := v_conflicts || jsonb_build_array(
        jsonb_build_object(
          'kind', 'booking',
          'index', v_index,
          'site_id', v_site_id,
          'site_name', v_site_name,
          'starts_on', v_starts,
          'ends_on', v_ends,
          'booking_id', rec.id,
          'status', rec.status_name,
          'check_in', rec.check_in,
          'check_out', rec.check_out
        )
      );
    END LOOP;
  END LOOP;

  -- Intra-batch overlap among create/update ranges on the same site.
  -- Report the original p_ops indexes, not positions in the filtered arrays.
  IF v_batch_ops IS NOT NULL THEN
    FOR v_i IN 1..coalesce(array_length(v_batch_ops, 1), 0)
    LOOP
      IF v_batch_ops[v_i] NOT IN ('create', 'update') THEN
        CONTINUE;
      END IF;
      FOR v_j IN (v_i + 1)..coalesce(array_length(v_batch_ops, 1), 0)
      LOOP
        IF v_batch_ops[v_j] NOT IN ('create', 'update') THEN
          CONTINUE;
        END IF;
        IF v_batch_sites[v_i] = v_batch_sites[v_j]
           AND daterange(v_batch_starts[v_i], v_batch_ends[v_i], '[)')
               && daterange(v_batch_starts[v_j], v_batch_ends[v_j], '[)') THEN
          v_conflicts := v_conflicts || jsonb_build_array(
            jsonb_build_object(
              'kind', 'batch_overlap',
              'index', v_batch_indices[v_j],
              'other_index', v_batch_indices[v_i],
              'site_id', v_batch_sites[v_i],
              'starts_on', v_batch_starts[v_j],
              'ends_on', v_batch_ends[v_j]
            )
          );
        END IF;
      END LOOP;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'ok', jsonb_array_length(v_invalid) = 0 AND jsonb_array_length(v_conflicts) = 0,
    'campground_id', p_campground_id,
    'action_type', 'bulk_availability_blocks',
    'changes', v_changes,
    'invalid', v_invalid,
    'conflicts', v_conflicts
  );
END;
$$;

REVOKE ALL ON FUNCTION public._campy_preview_bulk_availability(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_preview_bulk_availability(uuid, jsonb) FROM anon;
REVOKE ALL ON FUNCTION public._campy_preview_bulk_availability(uuid, jsonb) FROM authenticated;

COMMENT ON FUNCTION public.preview_bulk_site_availability_blocks(uuid, jsonb) IS
  'Preview a single-campground bulk availability-block change (#90 slice 1, #193). '
  'Requires can_manage_campground. Returns structured booking/block conflicts, '
  'including live renewal holds. Writes nothing. Rejects cross-campground sites/blocks.';

-- ---------------------------------------------------------------------------
-- Site move (#222) must see seasonal stays and live renewal holds
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.list_campground_bookings_for_ops(uuid);

CREATE FUNCTION public.list_campground_bookings_for_ops(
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
  stay_type text,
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
    b.stay_type,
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
  'Park-ops booking list for one campground (#196, #193). Requires can_manage_campground. '
  'Returns stay, party, amount snapshots, stay type, and guest name/email unless the profile is soft-deleted. '
  'Profiles SELECT stays own-row.';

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

  -- Seasonal stays keep a season total and the rolled-over site. Slice 1
  -- does not move them through the nightly site-move dialog.
  IF v_booking.stay_type = 'seasonal' THEN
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
  'pending hold or confirmed nightly stay still in progress or upcoming (#222, #193).';

REVOKE ALL ON FUNCTION public._campy_booking_site_move_load(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_booking_site_move_load(uuid)
  FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public._campy_booking_site_move_load(uuid) TO service_role;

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
  'NULL when a target site may receive this booking (#222, #193). Hard blocks match '
  'create_booking except party-over-capacity, which is a warning only. Live renewal '
  'holds and seasonal-only sites block a nightly move. service_role / DEFINER callers only.';

REVOKE ALL ON FUNCTION public._campy_booking_site_move_block_reason(public.bookings, uuid)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_booking_site_move_block_reason(public.bookings, uuid)
  FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public._campy_booking_site_move_block_reason(public.bookings, uuid)
  TO service_role;

COMMIT;

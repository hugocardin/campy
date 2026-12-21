-- Issue 162 slice 1: per-park child age bands, party pricing, booking snapshots.
-- Leave issue 162 open (slices 2–3 are separate). No UI. Schema ships as a migration.
-- Live history checked before authoring: latest applied 20261220172103; this file
-- is newer than repo 20261220183000. Do not apply from this agent to the shared project.

BEGIN;

CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;

-- ---------------------------------------------------------------------------
-- campground_age_bands
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.campground_age_bands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campground_id uuid NOT NULL REFERENCES public.campgrounds (id) ON DELETE CASCADE,
  code text NOT NULL,
  age_range int4range NOT NULL,
  nightly_amount numeric(8, 2) NOT NULL DEFAULT 0,
  counts_toward_capacity boolean NOT NULL DEFAULT true,
  counts_toward_included boolean NOT NULL DEFAULT true,
  sort_order smallint,
  CONSTRAINT campground_age_bands_code_chk
    CHECK (
      code = btrim(code)
      AND char_length(code) BETWEEN 1 AND 40
      AND code ~ '^[a-z0-9][a-z0-9_-]*$'
    ),
  CONSTRAINT campground_age_bands_amount_chk
    CHECK (nightly_amount >= 0),
  CONSTRAINT campground_age_bands_range_chk
    CHECK (
      NOT isempty(age_range)
      AND lower_inc(age_range)
      AND NOT upper_inc(age_range)
      AND lower(age_range) >= 0
      AND upper(age_range) IS NOT NULL
      AND upper(age_range) <= 18
      AND lower(age_range) < upper(age_range)
    ),
  CONSTRAINT campground_age_bands_campground_code_key
    UNIQUE (campground_id, code)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.campground_age_bands'::regclass
      AND conname = 'campground_age_bands_no_overlap'
  ) THEN
    ALTER TABLE public.campground_age_bands
      ADD CONSTRAINT campground_age_bands_no_overlap
      EXCLUDE USING gist (
        campground_id WITH =,
        age_range WITH &&
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS campground_age_bands_campground_idx
  ON public.campground_age_bands (campground_id, sort_order, code);

COMMENT ON TABLE public.campground_age_bands IS
  'Per-park child age bands (#162). Half-open int4range ages; adult cutoff is '
  'the highest upper bound (<= 18). No rows = legacy pricing (every guest is an adult).';

COMMENT ON COLUMN public.campground_age_bands.age_range IS
  'Half-open [low, high) whole-year ages. Coverage must be contiguous from 0.';

-- Direct DML is allowed by RLS, so contiguity cannot live only in the RPC.
-- Deferred so a multi-row replace can pass through intermediate gaps.
CREATE OR REPLACE FUNCTION public.campground_age_bands_enforce_coverage()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_camp uuid;
  v_seen uuid[] := ARRAY[]::uuid[];
  v_prev integer;
  v_low integer;
  v_high integer;
  v_n integer;
BEGIN
  FOREACH v_camp IN ARRAY ARRAY[
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW.campground_id END,
    CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.campground_id END
  ]
  LOOP
    IF v_camp IS NULL OR v_camp = ANY (v_seen) THEN
      CONTINUE;
    END IF;
    v_seen := v_seen || v_camp;
    v_prev := 0;
    v_n := 0;
    FOR v_low, v_high IN
      SELECT lower(b.age_range), upper(b.age_range)
      FROM public.campground_age_bands AS b
      WHERE b.campground_id = v_camp
      ORDER BY lower(b.age_range), b.code
    LOOP
      v_n := v_n + 1;
      IF v_n = 1 AND v_low IS DISTINCT FROM 0 THEN
        RAISE EXCEPTION 'campground_age_bands coverage must start at age 0'
          USING ERRCODE = '23514', DETAIL = 'age_gap';
      END IF;
      IF v_n > 1 AND v_low IS DISTINCT FROM v_prev THEN
        RAISE EXCEPTION 'campground_age_bands must be contiguous and gap-free'
          USING ERRCODE = '23514', DETAIL = 'age_gap';
      END IF;
      v_prev := v_high;
    END LOOP;
    IF v_n > 0 AND (v_prev < 1 OR v_prev > 18) THEN
      RAISE EXCEPTION 'campground_age_bands adult cutoff must be <= 18'
        USING ERRCODE = '23514', DETAIL = 'invalid_bands';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.campground_age_bands_enforce_coverage() FROM PUBLIC;

DROP TRIGGER IF EXISTS campground_age_bands_coverage ON public.campground_age_bands;
CREATE CONSTRAINT TRIGGER campground_age_bands_coverage
  AFTER INSERT OR UPDATE OR DELETE ON public.campground_age_bands
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.campground_age_bands_enforce_coverage();

COMMENT ON COLUMN public.campground_age_bands.nightly_amount IS
  'Nightly fee in the park currency. 0 = free. Not weekend/season adjusted.';

COMMENT ON CONSTRAINT campground_age_bands_no_overlap ON public.campground_age_bands IS
  'btree_gist exclusion: one campground cannot have overlapping age_range values.';

ALTER TABLE public.campground_age_bands ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS campground_age_bands_select_active ON public.campground_age_bands;
CREATE POLICY campground_age_bands_select_active
  ON public.campground_age_bands
  FOR SELECT
  TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.campgrounds AS c
      WHERE c.id = campground_id
        AND c.active
    )
  );

DROP POLICY IF EXISTS campground_age_bands_select_park_ops ON public.campground_age_bands;
CREATE POLICY campground_age_bands_select_park_ops
  ON public.campground_age_bands
  FOR SELECT
  TO authenticated
  USING ((SELECT public.can_manage_campground(campground_id)));

DROP POLICY IF EXISTS campground_age_bands_insert_park_ops ON public.campground_age_bands;
CREATE POLICY campground_age_bands_insert_park_ops
  ON public.campground_age_bands
  FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT public.can_manage_campground(campground_id)));

DROP POLICY IF EXISTS campground_age_bands_update_park_ops ON public.campground_age_bands;
CREATE POLICY campground_age_bands_update_park_ops
  ON public.campground_age_bands
  FOR UPDATE
  TO authenticated
  USING ((SELECT public.can_manage_campground(campground_id)))
  WITH CHECK ((SELECT public.can_manage_campground(campground_id)));

DROP POLICY IF EXISTS campground_age_bands_delete_park_ops ON public.campground_age_bands;
CREATE POLICY campground_age_bands_delete_park_ops
  ON public.campground_age_bands
  FOR DELETE
  TO authenticated
  USING ((SELECT public.can_manage_campground(campground_id)));

REVOKE ALL ON TABLE public.campground_age_bands FROM PUBLIC;
REVOKE ALL ON TABLE public.campground_age_bands FROM anon, authenticated;
GRANT SELECT ON TABLE public.campground_age_bands TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON TABLE public.campground_age_bands TO authenticated;

-- ---------------------------------------------------------------------------
-- Booking party snapshot columns
-- ---------------------------------------------------------------------------

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS adult_count smallint;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS child_ages smallint[];

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS age_bands_snapshot jsonb;

CREATE OR REPLACE FUNCTION public.booking_child_ages_ok(p_ages smallint[])
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT
    p_ages IS NULL
    OR (
      (array_ndims(p_ages) IS NULL OR array_ndims(p_ages) = 1)
      AND cardinality(p_ages) <= 8
      AND NOT EXISTS (
        SELECT 1
        FROM unnest(p_ages) AS a(age)
        WHERE a.age IS NULL OR a.age < 0 OR a.age > 17
      )
    );
$$;

COMMENT ON FUNCTION public.booking_child_ages_ok(smallint[]) IS
  'True when child ages are NULL or a 1-D array of at most 8 values in 0..17 (#162).';

REVOKE ALL ON FUNCTION public.booking_child_ages_ok(smallint[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.booking_child_ages_ok(smallint[])
  TO anon, authenticated, service_role;

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_adult_count_range;
ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_adult_count_range
  CHECK (adult_count IS NULL OR (adult_count >= 1 AND adult_count <= 20));

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_child_ages_ok;
ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_child_ages_ok
  CHECK (public.booking_child_ages_ok(child_ages));

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_age_bands_snapshot_array;
ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_age_bands_snapshot_array
  CHECK (
    age_bands_snapshot IS NULL
    OR jsonb_typeof(age_bands_snapshot) = 'array'
  );

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_party_snapshot_pair;
ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_party_snapshot_pair
  CHECK (
    (adult_count IS NULL AND child_ages IS NULL)
    OR (adult_count IS NOT NULL AND child_ages IS NOT NULL)
  );

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_party_totals_chk;
ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_party_totals_chk
  CHECK (
    adult_count IS NULL
    OR child_ages IS NULL
    OR (
      adult_count + cardinality(child_ages) <= 20
      AND (
        guest_count IS NULL
        OR guest_count = adult_count + cardinality(child_ages)
      )
    )
  );

COMMENT ON COLUMN public.bookings.adult_count IS
  'Adults at create_booking (#162). Legacy guests=N stores N adults and empty child_ages. '
  'Paired with child_ages.';

COMMENT ON COLUMN public.bookings.child_ages IS
  'Child ages in whole years at check-in (#162). 0 = under 1, max 17, at most 8.';

COMMENT ON COLUMN public.bookings.age_bands_snapshot IS
  'Campground age bands frozen at create_booking (#162). Empty array = park had no bands. '
  'Occupancy edge revenue reprices from this snapshot.';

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
  created_at,
  updated_at
) ON TABLE public.bookings TO authenticated;

-- ---------------------------------------------------------------------------
-- Party + band helpers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.campground_age_bands_snapshot(p_campground_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT coalesce(
    (
      SELECT jsonb_agg(
        jsonb_build_object(
          'code', b.code,
          'age_min', lower(b.age_range),
          'age_max', upper(b.age_range),
          'nightly_amount', b.nightly_amount,
          'counts_toward_capacity', b.counts_toward_capacity,
          'counts_toward_included', b.counts_toward_included,
          'sort_order', b.sort_order
        )
        ORDER BY lower(b.age_range), b.code
      )
      FROM public.campground_age_bands AS b
      WHERE b.campground_id = p_campground_id
    ),
    '[]'::jsonb
  );
$$;

COMMENT ON FUNCTION public.campground_age_bands_snapshot(uuid) IS
  'Live age-band snapshot for a campground. [] when the park has no bands.';

REVOKE ALL ON FUNCTION public.campground_age_bands_snapshot(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.campground_age_bands_snapshot(uuid)
  TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.age_bands_have_paid_child(p_bands jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM jsonb_array_elements(
      CASE
        WHEN p_bands IS NULL OR jsonb_typeof(p_bands) IS DISTINCT FROM 'array'
          THEN '[]'::jsonb
        ELSE p_bands
      END
    ) AS e(band)
    WHERE coalesce((band ->> 'nightly_amount')::numeric, 0) > 0
  );
$$;

COMMENT ON FUNCTION public.age_bands_have_paid_child(jsonb) IS
  'True when any snapshot band has nightly_amount > 0.';

REVOKE ALL ON FUNCTION public.age_bands_have_paid_child(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.age_bands_have_paid_child(jsonb)
  TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.normalize_stay_party(
  p_guests integer,
  p_adults integer,
  p_child_ages smallint[]
)
RETURNS TABLE (
  ok boolean,
  party_set boolean,
  adults integer,
  child_ages smallint[],
  guest_total integer,
  reason text
)
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_children smallint[];
  v_adults integer;
  v_total integer;
  v_age smallint;
BEGIN
  -- Party params win when either is present. Legacy guests=N means N adults.
  IF p_adults IS NULL AND p_child_ages IS NULL THEN
    IF p_guests IS NULL THEN
      ok := true;
      party_set := false;
      adults := NULL;
      child_ages := NULL;
      guest_total := NULL;
      reason := NULL;
      RETURN NEXT;
      RETURN;
    END IF;
    IF p_guests < public.guest_count_min() OR p_guests > public.guest_count_max() THEN
      ok := false;
      party_set := false;
      adults := NULL;
      child_ages := NULL;
      guest_total := NULL;
      reason := 'invalid_guests';
      RETURN NEXT;
      RETURN;
    END IF;
    ok := true;
    party_set := true;
    adults := p_guests;
    child_ages := ARRAY[]::smallint[];
    guest_total := p_guests;
    reason := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  IF p_adults IS NULL
     OR p_adults < 1
     OR p_adults > public.guest_count_max() THEN
    ok := false;
    party_set := false;
    reason := 'invalid_party';
    RETURN NEXT;
    RETURN;
  END IF;

  v_children := coalesce(p_child_ages, ARRAY[]::smallint[]);
  IF cardinality(v_children) > 8 OR NOT public.booking_child_ages_ok(v_children) THEN
    ok := false;
    party_set := false;
    reason := 'invalid_party';
    RETURN NEXT;
    RETURN;
  END IF;

  FOREACH v_age IN ARRAY v_children
  LOOP
    IF v_age IS NULL OR v_age < 0 OR v_age > 17 THEN
      ok := false;
      party_set := false;
      reason := 'invalid_party';
      RETURN NEXT;
      RETURN;
    END IF;
  END LOOP;

  v_adults := p_adults;
  v_total := v_adults + cardinality(v_children);
  IF v_total < public.guest_count_min() OR v_total > public.guest_count_max() THEN
    ok := false;
    party_set := false;
    reason := 'invalid_party';
    RETURN NEXT;
    RETURN;
  END IF;

  ok := true;
  party_set := true;
  adults := v_adults;
  child_ages := v_children;
  guest_total := v_total;
  reason := NULL;
  RETURN NEXT;
END;
$$;

COMMENT ON FUNCTION public.normalize_stay_party(integer, integer, smallint[]) IS
  'Resolve search/book party. Party params require >=1 adult, children 0..17, '
  'max 8 children, total 1..20. Legacy guests treats every guest as an adult.';

REVOKE ALL ON FUNCTION public.normalize_stay_party(integer, integer, smallint[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.normalize_stay_party(integer, integer, smallint[])
  TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.age_band_for_child(p_bands jsonb, p_age integer)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT band
  FROM jsonb_array_elements(
    CASE
      WHEN p_bands IS NULL OR jsonb_typeof(p_bands) IS DISTINCT FROM 'array'
        THEN '[]'::jsonb
      ELSE p_bands
    END
  ) AS e(band)
  WHERE p_age >= (band ->> 'age_min')::integer
    AND p_age < (band ->> 'age_max')::integer
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.age_band_for_child(jsonb, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.age_band_for_child(jsonb, integer)
  TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.stay_party_capacity_count(
  p_guests integer,
  p_adults integer,
  p_child_ages smallint[],
  p_age_bands jsonb
)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_party record;
  v_bands jsonb;
  v_count integer;
  v_age smallint;
  v_band jsonb;
BEGIN
  SELECT * INTO v_party
  FROM public.normalize_stay_party(p_guests, p_adults, p_child_ages);
  IF v_party.ok IS NOT TRUE OR v_party.party_set IS NOT TRUE THEN
    RETURN NULL;
  END IF;

  v_bands := CASE
    WHEN p_age_bands IS NULL OR jsonb_typeof(p_age_bands) IS DISTINCT FROM 'array'
      THEN '[]'::jsonb
    ELSE p_age_bands
  END;

  -- No bands: every guest counts (today's behavior).
  IF jsonb_array_length(v_bands) = 0 THEN
    RETURN v_party.guest_total;
  END IF;

  v_count := v_party.adults;
  FOREACH v_age IN ARRAY v_party.child_ages
  LOOP
    v_band := public.age_band_for_child(v_bands, v_age);
    -- Ages above the highest band price and count as adults.
    IF v_band IS NULL THEN
      v_count := v_count + 1;
    ELSIF coalesce((v_band ->> 'counts_toward_capacity')::boolean, true) THEN
      v_count := v_count + 1;
    END IF;
  END LOOP;
  RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.stay_party_capacity_count(integer, integer, smallint[], jsonb) IS
  'Guests that count toward sites.max_guests. No bands: total party. '
  'With bands: adults plus children whose band counts_toward_capacity.';

REVOKE ALL ON FUNCTION public.stay_party_capacity_count(integer, integer, smallint[], jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.stay_party_capacity_count(integer, integer, smallint[], jsonb)
  TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.site_party_nightly_surcharge(
  p_rules jsonb,
  p_guests integer,
  p_adults integer,
  p_child_ages smallint[],
  p_age_bands jsonb
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_party record;
  v_bands jsonb;
  v_key text;
  v_per jsonb;
  v_amount numeric;
  v_included_num numeric;
  v_included integer := 0;
  v_adults integer;
  v_age smallint;
  v_band jsonb;
  v_child_fees numeric := 0;
  v_slots integer;
  v_free_children integer := 0;
  v_paid_adults integer;
  v_rates numeric[] := ARRAY[]::numeric[];
  v_rate numeric;
  v_i integer;
BEGIN
  SELECT * INTO v_party
  FROM public.normalize_stay_party(p_guests, p_adults, p_child_ages);
  IF v_party.ok IS NOT TRUE OR v_party.party_set IS NOT TRUE THEN
    RETURN 0;
  END IF;

  v_bands := CASE
    WHEN p_age_bands IS NULL OR jsonb_typeof(p_age_bands) IS DISTINCT FROM 'array'
      THEN '[]'::jsonb
    ELSE p_age_bands
  END;

  -- No bands: today's per-person surcharge on the whole party.
  IF jsonb_array_length(v_bands) = 0 THEN
    RETURN public.site_per_person_surcharge(p_rules, v_party.guest_total);
  END IF;

  -- Usable per-person rule (same alias order / finite checks as site_per_person_surcharge).
  IF p_rules IS NOT NULL AND jsonb_typeof(p_rules) = 'object' THEN
    FOREACH v_key IN ARRAY ARRAY['perPerson', 'per_person', 'per-person']
    LOOP
      IF NOT (p_rules ? v_key) THEN
        CONTINUE;
      END IF;
      v_per := p_rules -> v_key;
      IF jsonb_typeof(v_per) IS DISTINCT FROM 'object' THEN
        CONTINUE;
      END IF;
      v_amount := NULL;
      BEGIN
        v_amount := NULLIF(v_per ->> 'amount', '')::numeric;
      EXCEPTION
        WHEN others THEN
          v_amount := NULL;
      END;
      -- Included slots apply even when the extra-adult amount is 0 or omitted.
      -- Child band fees still use leftover included slots.
      v_included_num := NULL;
      BEGIN
        v_included_num := NULLIF(v_per ->> 'included', '')::numeric;
      EXCEPTION
        WHEN others THEN
          v_included_num := NULL;
      END;
      IF v_included_num IS NULL
         OR v_included_num < 0
         OR v_included_num = 'NaN'::numeric
         OR v_included_num = 'Infinity'::numeric
         OR v_included_num = '-Infinity'::numeric THEN
        v_included := 0;
      ELSIF v_included_num > public.guest_count_max() THEN
        v_included := public.guest_count_max();
      ELSE
        v_included := floor(v_included_num)::integer;
      END IF;
      IF v_amount IS NULL
         OR v_amount <= 0
         OR v_amount = 'NaN'::numeric
         OR v_amount = 'Infinity'::numeric
         OR v_amount = '-Infinity'::numeric THEN
        v_amount := 0;
      END IF;
      EXIT;
    END LOOP;
  END IF;
  IF v_amount IS NULL
     OR v_amount < 0
     OR v_amount = 'NaN'::numeric
     OR v_amount = 'Infinity'::numeric
     OR v_amount = '-Infinity'::numeric THEN
    v_amount := 0;
  END IF;

  v_adults := v_party.adults;
  FOREACH v_age IN ARRAY v_party.child_ages
  LOOP
    v_band := public.age_band_for_child(v_bands, v_age);
    IF v_band IS NULL THEN
      v_adults := v_adults + 1;
    ELSE
      v_rate := coalesce((v_band ->> 'nightly_amount')::numeric, 0);
      IF coalesce((v_band ->> 'counts_toward_included')::boolean, true) THEN
        v_rates := v_rates || v_rate;
      ELSE
        v_child_fees := v_child_fees + v_rate;
      END IF;
    END IF;
  END LOOP;

  -- Adults fill included slots first; leftover slots go to included children,
  -- highest nightly rate first.
  v_slots := GREATEST(0, v_included - v_adults);
  IF cardinality(v_rates) > 0 THEN
    SELECT coalesce(array_agg(r ORDER BY r DESC), ARRAY[]::numeric[])
    INTO v_rates
    FROM unnest(v_rates) AS r;
    FOR v_i IN 1 .. cardinality(v_rates)
    LOOP
      IF v_free_children < v_slots THEN
        v_free_children := v_free_children + 1;
      ELSE
        v_child_fees := v_child_fees + v_rates[v_i];
      END IF;
    END LOOP;
  END IF;

  v_paid_adults := GREATEST(0, v_adults - v_included);
  RETURN round((v_paid_adults * v_amount) + v_child_fees, 2);
END;
$$;

COMMENT ON FUNCTION public.site_party_nightly_surcharge(jsonb, integer, integer, smallint[], jsonb) IS
  'Nightly party surcharge. No bands: legacy per-person. With bands: adults use '
  'perPerson after included slots; children pay band nightly_amount unless an '
  'included slot remains (highest child rate first).';

REVOKE ALL ON FUNCTION public.site_party_nightly_surcharge(jsonb, integer, integer, smallint[], jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.site_party_nightly_surcharge(jsonb, integer, integer, smallint[], jsonb)
  TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- set_campground_age_bands: atomic replace + contiguous coverage
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_campground_age_bands(
  p_campground_id uuid,
  p_bands jsonb
)
RETURNS SETOF public.campground_age_bands
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_item jsonb;
  v_code text;
  v_min integer;
  v_max integer;
  v_amount numeric;
  v_cap boolean;
  v_incl boolean;
  v_sort smallint;
  v_prev_max integer := 0;
  v_n integer := 0;
  v_seen text[] := ARRAY[]::text[];
BEGIN
  IF p_campground_id IS NULL OR NOT public.can_manage_campground(p_campground_id) THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.campgrounds AS c WHERE c.id = p_campground_id) THEN
    RAISE EXCEPTION 'campground not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_bands IS NULL OR jsonb_typeof(p_bands) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'set_campground_age_bands: bands must be a JSON array'
      USING ERRCODE = '22023',
            DETAIL = 'invalid_bands';
  END IF;

  IF jsonb_array_length(p_bands) > 18 THEN
    RAISE EXCEPTION 'set_campground_age_bands: too many bands'
      USING ERRCODE = '22023',
            DETAIL = 'invalid_bands';
  END IF;

  PERFORM 1 FROM public.campgrounds AS c WHERE c.id = p_campground_id FOR UPDATE;

  -- Validate every field before any cast used for ordering or mutation.
  FOR v_item IN
    SELECT value
    FROM jsonb_array_elements(p_bands) AS e(value)
  LOOP
    IF jsonb_typeof(v_item) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'set_campground_age_bands: band must be an object'
        USING ERRCODE = '22023', DETAIL = 'invalid_bands';
    END IF;
    v_code := lower(btrim(coalesce(v_item ->> 'code', '')));
    IF v_code !~ '^[a-z0-9][a-z0-9_-]*$' OR char_length(v_code) > 40 THEN
      RAISE EXCEPTION 'set_campground_age_bands: invalid code'
        USING ERRCODE = '22023', DETAIL = 'invalid_bands';
    END IF;
    IF v_code = ANY (v_seen) THEN
      RAISE EXCEPTION 'set_campground_age_bands: duplicate code'
        USING ERRCODE = '22023', DETAIL = 'invalid_bands';
    END IF;
    v_seen := v_seen || v_code;

    IF coalesce(v_item ->> 'age_min', '') !~ '^[0-9]+$'
       OR coalesce(v_item ->> 'age_max', '') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'set_campground_age_bands: invalid age bounds'
        USING ERRCODE = '22023', DETAIL = 'invalid_bands';
    END IF;
    -- Compare as numeric first: a long digit string overflows integer.
    IF (v_item ->> 'age_min')::numeric < 0
       OR (v_item ->> 'age_max')::numeric > 18
       OR (v_item ->> 'age_min')::numeric >= (v_item ->> 'age_max')::numeric THEN
      RAISE EXCEPTION 'set_campground_age_bands: age bounds must be 0 <= min < max <= 18'
        USING ERRCODE = '22023', DETAIL = 'invalid_bands';
    END IF;
    v_min := (v_item ->> 'age_min')::integer;
    v_max := (v_item ->> 'age_max')::integer;

    BEGIN
      v_amount := coalesce((v_item ->> 'nightly_amount')::numeric, 0);
    EXCEPTION
      WHEN others THEN
        RAISE EXCEPTION 'set_campground_age_bands: invalid nightly_amount'
          USING ERRCODE = '22023', DETAIL = 'invalid_bands';
    END;
    IF v_amount < 0
       OR v_amount = 'NaN'::numeric
       OR v_amount = 'Infinity'::numeric
       OR v_amount = '-Infinity'::numeric
       OR round(v_amount, 2) > 999999.99 THEN
      RAISE EXCEPTION 'set_campground_age_bands: nightly_amount must be >= 0'
        USING ERRCODE = '22023', DETAIL = 'invalid_bands';
    END IF;

    IF v_item ? 'counts_toward_capacity'
       AND jsonb_typeof(v_item -> 'counts_toward_capacity') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'set_campground_age_bands: counts_toward_capacity must be boolean'
        USING ERRCODE = '22023', DETAIL = 'invalid_bands';
    END IF;
    IF v_item ? 'counts_toward_included'
       AND jsonb_typeof(v_item -> 'counts_toward_included') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'set_campground_age_bands: counts_toward_included must be boolean'
        USING ERRCODE = '22023', DETAIL = 'invalid_bands';
    END IF;
    IF v_item ? 'sort_order'
       AND jsonb_typeof(v_item -> 'sort_order') IS DISTINCT FROM 'null' THEN
      IF jsonb_typeof(v_item -> 'sort_order') IS DISTINCT FROM 'number'
         OR (v_item ->> 'sort_order') !~ '^-?[0-9]+$'
         OR (v_item ->> 'sort_order')::numeric < -32768
         OR (v_item ->> 'sort_order')::numeric > 32767 THEN
        RAISE EXCEPTION 'set_campground_age_bands: invalid sort_order'
          USING ERRCODE = '22023', DETAIL = 'invalid_bands';
      END IF;
    END IF;
  END LOOP;

  -- Contiguity after every row is known to have integer bounds.
  FOR v_item IN
    SELECT value
    FROM jsonb_array_elements(p_bands) AS e(value)
    ORDER BY (value ->> 'age_min')::integer, value ->> 'code'
  LOOP
    v_n := v_n + 1;
    v_min := (v_item ->> 'age_min')::integer;
    v_max := (v_item ->> 'age_max')::integer;
    IF v_n = 1 AND v_min <> 0 THEN
      RAISE EXCEPTION 'set_campground_age_bands: coverage must start at age 0'
        USING ERRCODE = '22023', DETAIL = 'age_gap';
    END IF;
    IF v_n > 1 AND v_min <> v_prev_max THEN
      RAISE EXCEPTION 'set_campground_age_bands: bands must be contiguous and gap-free'
        USING ERRCODE = '22023', DETAIL = 'age_gap';
    END IF;
    v_prev_max := v_max;
  END LOOP;

  IF v_n > 0 AND (v_prev_max < 1 OR v_prev_max > 18) THEN
    RAISE EXCEPTION 'set_campground_age_bands: adult cutoff must be <= 18'
      USING ERRCODE = '22023', DETAIL = 'invalid_bands';
  END IF;

  DELETE FROM public.campground_age_bands AS b
  WHERE b.campground_id = p_campground_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_bands) AS e(value)
  LOOP
    v_code := lower(btrim(v_item ->> 'code'));
    v_min := (v_item ->> 'age_min')::integer;
    v_max := (v_item ->> 'age_max')::integer;
    v_amount := round(coalesce((v_item ->> 'nightly_amount')::numeric, 0), 2);
    v_cap := coalesce((v_item ->> 'counts_toward_capacity')::boolean, true);
    v_incl := coalesce((v_item ->> 'counts_toward_included')::boolean, true);
    v_sort := NULL;
    IF v_item ? 'sort_order' AND nullif(v_item ->> 'sort_order', '') IS NOT NULL THEN
      v_sort := (v_item ->> 'sort_order')::smallint;
    END IF;

    INSERT INTO public.campground_age_bands (
      campground_id, code, age_range, nightly_amount,
      counts_toward_capacity, counts_toward_included, sort_order
    ) VALUES (
      p_campground_id,
      v_code,
      int4range(v_min, v_max, '[)'),
      v_amount,
      v_cap,
      v_incl,
      v_sort
    );
  END LOOP;

  RETURN QUERY
  SELECT b.*
  FROM public.campground_age_bands AS b
  WHERE b.campground_id = p_campground_id
  ORDER BY lower(b.age_range), b.code;
END;
$$;

COMMENT ON FUNCTION public.set_campground_age_bands(uuid, jsonb) IS
  'Replace a park''s age bands atomically. Empty array clears bands (legacy pricing). '
  'Non-empty bands must cover contiguous ages from 0 through an adult cutoff <= 18. '
  'Requires can_manage_campground.';

REVOKE ALL ON FUNCTION public.set_campground_age_bands(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_campground_age_bands(uuid, jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.set_campground_age_bands(uuid, jsonb)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Pricing helpers: drop old signatures, recreate with defaulted party args
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.campground_has_matching_site(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date, integer
);
DROP FUNCTION IF EXISTS public.campground_matching_site_min_price(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date, integer
);
DROP FUNCTION IF EXISTS public.site_effective_nightly_price(
  numeric, jsonb, date, date, integer
);
DROP FUNCTION IF EXISTS public.site_stay_total_price(
  numeric, jsonb, date, date, integer
);
DROP FUNCTION IF EXISTS public.site_price_for_night(
  numeric, jsonb, date, integer
);

CREATE OR REPLACE FUNCTION public.site_price_for_night(
  p_base numeric,
  p_rules jsonb,
  p_night date,
  p_guests integer DEFAULT NULL,
  p_adults integer DEFAULT NULL,
  p_child_ages smallint[] DEFAULT NULL,
  p_age_bands jsonb DEFAULT NULL
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_price numeric;
  v_md integer;
  v_seasons jsonb;
  v_item jsonb;
  v_start text;
  v_end text;
  v_start_md integer;
  v_end_md integer;
  v_amount numeric;
  v_mult numeric;
  v_candidate numeric;
  v_weekend jsonb;
  v_iso_dow integer;
  v_cap numeric := 100000;
  v_surcharge numeric;
  v_rules jsonb;
BEGIN
  IF p_base IS NULL OR p_base < 0 OR p_night IS NULL THEN
    RETURN NULL;
  END IF;

  v_price := round(p_base, 2);
  v_rules := p_rules;

  IF v_rules IS NOT NULL
     AND jsonb_typeof(v_rules) = 'object'
     AND v_rules <> '{}'::jsonb THEN
    v_md := (EXTRACT(MONTH FROM p_night)::integer * 100)
      + EXTRACT(DAY FROM p_night)::integer;

    IF (v_rules ? 'seasons')
       AND jsonb_typeof(v_rules -> 'seasons') IS DISTINCT FROM 'null' THEN
      v_seasons := v_rules -> 'seasons';
    ELSE
      v_seasons := v_rules -> 'season';
    END IF;

    IF v_seasons IS NOT NULL THEN
      IF jsonb_typeof(v_seasons) = 'object' THEN
        v_seasons := jsonb_build_array(v_seasons);
      END IF;
      IF jsonb_typeof(v_seasons) = 'array' THEN
        FOR v_item IN SELECT value FROM jsonb_array_elements(v_seasons)
        LOOP
          IF jsonb_typeof(v_item) IS DISTINCT FROM 'object' THEN
            CONTINUE;
          END IF;
          v_start := nullif(btrim(v_item ->> 'start'), '');
          v_end := nullif(btrim(v_item ->> 'end'), '');
          IF v_start IS NULL OR v_end IS NULL
             OR v_start !~ '^\d{2}-\d{2}$'
             OR v_end !~ '^\d{2}-\d{2}$' THEN
            CONTINUE;
          END IF;
          BEGIN
            PERFORM to_date('2000-' || v_start, 'YYYY-MM-DD');
            PERFORM to_date('2000-' || v_end, 'YYYY-MM-DD');
          EXCEPTION
            WHEN others THEN
              CONTINUE;
          END;
          v_start_md := (substring(v_start from 1 for 2)::integer * 100)
            + substring(v_start from 4 for 2)::integer;
          v_end_md := (substring(v_end from 1 for 2)::integer * 100)
            + substring(v_end from 4 for 2)::integer;

          IF NOT (
            (v_md = 229 AND v_end_md = 228
              AND (
                (v_start_md <= v_end_md AND v_start_md <= 229)
                OR v_start_md > v_end_md
              ))
            OR (v_start_md <= v_end_md AND v_md BETWEEN v_start_md AND v_end_md)
            OR (v_start_md > v_end_md
                AND (v_md >= v_start_md OR v_md <= v_end_md))
          ) THEN
            CONTINUE;
          END IF;

          v_amount := NULL;
          v_mult := NULL;
          BEGIN
            v_amount := NULLIF(v_item ->> 'amount', '')::numeric;
          EXCEPTION
            WHEN others THEN
              v_amount := NULL;
          END;
          BEGIN
            v_mult := NULLIF(v_item ->> 'multiplier', '')::numeric;
          EXCEPTION
            WHEN others THEN
              v_mult := NULL;
          END;

          IF (v_amount IS NULL OR v_amount <= 0)
             AND (v_mult IS NULL OR v_mult <= 0) THEN
            CONTINUE;
          END IF;

          IF v_amount IS NOT NULL AND v_amount > 0 THEN
            v_candidate := round(v_amount, 2);
          ELSE
            v_candidate := round(v_price * v_mult, 2);
          END IF;

          IF v_candidate > 0 AND v_candidate <= v_cap THEN
            v_price := v_candidate;
            EXIT;
          END IF;
        END LOOP;
      END IF;
    END IF;

    v_weekend := v_rules -> 'weekend';
    IF v_weekend IS NOT NULL AND jsonb_typeof(v_weekend) = 'object' THEN
      v_iso_dow := EXTRACT(ISODOW FROM p_night)::integer;
      IF v_iso_dow IN (5, 6) THEN
        v_amount := NULL;
        v_mult := NULL;
        BEGIN
          v_amount := NULLIF(v_weekend ->> 'amount', '')::numeric;
        EXCEPTION
          WHEN others THEN
            v_amount := NULL;
        END;
        BEGIN
          v_mult := NULLIF(v_weekend ->> 'multiplier', '')::numeric;
        EXCEPTION
          WHEN others THEN
            v_mult := NULL;
        END;
        IF v_amount IS NOT NULL AND v_amount > 0 THEN
          v_candidate := round(v_amount, 2);
        ELSIF v_mult IS NOT NULL AND v_mult > 0 THEN
          v_candidate := round(v_price * v_mult, 2);
        ELSE
          v_candidate := NULL;
        END IF;
        IF v_candidate IS NOT NULL
           AND v_candidate > 0
           AND v_candidate <= v_cap THEN
          v_price := v_candidate;
        END IF;
      END IF;
    END IF;
  END IF;

  -- Party surcharge applies even when pricing_rules is empty (child band fees).
  v_surcharge := public.site_party_nightly_surcharge(
    coalesce(v_rules, '{}'::jsonb),
    p_guests,
    p_adults,
    p_child_ages,
    p_age_bands
  );
  IF v_surcharge > 0 THEN
    v_candidate := round(v_price + v_surcharge, 2);
    IF v_candidate > v_cap THEN
      v_candidate := v_cap;
    END IF;
    IF v_candidate > 0 THEN
      v_price := v_candidate;
    END IF;
  END IF;

  RETURN v_price;
END;
$$;

COMMENT ON FUNCTION public.site_price_for_night(
  numeric, jsonb, date, integer, integer, smallint[], jsonb
) IS
  'Nightly price from base + weekend/season + party surcharge. '
  'p_adults/p_child_ages defaulted; legacy p_guests treats everyone as adults. '
  'p_age_bands NULL or [] keeps no-bands fallback.';

REVOKE ALL ON FUNCTION public.site_price_for_night(
  numeric, jsonb, date, integer, integer, smallint[], jsonb
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.site_price_for_night(
  numeric, jsonb, date, integer, integer, smallint[], jsonb
) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.site_stay_total_price(
  p_base numeric,
  p_rules jsonb,
  p_check_in date,
  p_check_out date,
  p_guests integer DEFAULT NULL,
  p_adults integer DEFAULT NULL,
  p_child_ages smallint[] DEFAULT NULL,
  p_age_bands jsonb DEFAULT NULL
)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_base IS NULL OR p_base < 0
      OR p_check_in IS NULL OR p_check_out IS NULL
      OR p_check_out <= p_check_in
      OR (p_check_out - p_check_in) > public.booking_max_nights()
      THEN NULL
    ELSE (
      SELECT round(
        sum(public.site_price_for_night(
          p_base, p_rules, d::date, p_guests, p_adults, p_child_ages, p_age_bands
        )),
        2
      )
      FROM generate_series(p_check_in, p_check_out - 1, interval '1 day') AS d
    )
  END;
$$;

COMMENT ON FUNCTION public.site_stay_total_price(
  numeric, jsonb, date, date, integer, integer, smallint[], jsonb
) IS
  'Sum of site_price_for_night over half-open [check_in, check_out). '
  'Optional party args. Occupancy reprices booking snapshots through this helper.';

REVOKE ALL ON FUNCTION public.site_stay_total_price(
  numeric, jsonb, date, date, integer, integer, smallint[], jsonb
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.site_stay_total_price(
  numeric, jsonb, date, date, integer, integer, smallint[], jsonb
) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.site_effective_nightly_price(
  p_base numeric,
  p_rules jsonb,
  p_check_in date DEFAULT NULL,
  p_check_out date DEFAULT NULL,
  p_guests integer DEFAULT NULL,
  p_adults integer DEFAULT NULL,
  p_child_ages smallint[] DEFAULT NULL,
  p_age_bands jsonb DEFAULT NULL
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_price numeric;
  v_surcharge numeric;
  v_candidate numeric;
  v_cap numeric := 100000;
  v_nights integer;
  v_total numeric;
BEGIN
  IF p_base IS NULL OR p_base < 0 THEN
    RETURN NULL;
  END IF;

  IF p_check_in IS NULL AND p_check_out IS NULL THEN
    v_price := round(p_base, 2);
    v_surcharge := public.site_party_nightly_surcharge(
      coalesce(p_rules, '{}'::jsonb),
      p_guests,
      p_adults,
      p_child_ages,
      p_age_bands
    );
    IF v_surcharge > 0 THEN
      v_candidate := round(v_price + v_surcharge, 2);
      IF v_candidate > v_cap THEN
        v_candidate := v_cap;
      END IF;
      IF v_candidate > 0 THEN
        RETURN v_candidate;
      END IF;
    END IF;
    RETURN v_price;
  END IF;

  IF p_check_in IS NULL OR p_check_out IS NULL OR p_check_out <= p_check_in
     OR (p_check_out - p_check_in) > public.booking_max_nights() THEN
    RETURN NULL;
  END IF;

  v_nights := (p_check_out - p_check_in);
  v_total := public.site_stay_total_price(
    p_base, p_rules, p_check_in, p_check_out,
    p_guests, p_adults, p_child_ages, p_age_bands
  );
  IF v_total IS NULL OR v_nights < 1 THEN
    RETURN NULL;
  END IF;
  RETURN round(v_total / v_nights, 2);
END;
$$;

COMMENT ON FUNCTION public.site_effective_nightly_price(
  numeric, jsonb, date, date, integer, integer, smallint[], jsonb
) IS
  'Average nightly for stay window; undated = base + party surcharge.';

REVOKE ALL ON FUNCTION public.site_effective_nightly_price(
  numeric, jsonb, date, date, integer, integer, smallint[], jsonb
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.site_effective_nightly_price(
  numeric, jsonb, date, date, integer, integer, smallint[], jsonb
) TO anon, authenticated, service_role;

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
  p_guests integer DEFAULT NULL,
  p_adults integer DEFAULT NULL,
  p_child_ages smallint[] DEFAULT NULL
)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT min(priced.effective)
  FROM (
    SELECT
      public.site_effective_nightly_price(
        s.price_per_night_base,
        s.pricing_rules,
        p_check_in,
        p_check_out,
        p_guests,
        p_adults,
        p_child_ages,
        party.bands
      ) AS effective
    FROM (
      SELECT public.campground_age_bands_snapshot(p_campground_id) AS bands
    ) AS snap
    CROSS JOIN LATERAL (
      SELECT
        snap.bands,
        public.stay_party_capacity_count(
          p_guests, p_adults, p_child_ages, snap.bands
        ) AS capacity_count
    ) AS party
    CROSS JOIN public.sites AS s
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
        party.capacity_count IS NULL
        OR s.max_guests >= party.capacity_count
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
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date,
  integer, integer, smallint[]
) IS
  'MIN effective nightly over matching sites. Capacity uses counts_toward_capacity '
  'when the park has age bands; otherwise every guest counts. SECURITY INVOKER.';

REVOKE ALL ON FUNCTION public.campground_matching_site_min_price(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date,
  integer, integer, smallint[]
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.campground_matching_site_min_price(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date,
  integer, integer, smallint[]
) TO anon, authenticated, service_role;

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
  p_check_out date DEFAULT NULL,
  p_guests integer DEFAULT NULL,
  p_adults integer DEFAULT NULL,
  p_child_ages smallint[] DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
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
    p_check_out,
    p_guests,
    p_adults,
    p_child_ages
  ) IS NOT NULL;
$$;

REVOKE ALL ON FUNCTION public.campground_has_matching_site(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date,
  integer, integer, smallint[]
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.campground_has_matching_site(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date,
  integer, integer, smallint[]
) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Search RPCs (single signature; old overloads dropped)
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.search_campgrounds(
  text, text[], smallint[], boolean, boolean, boolean, text, numeric, text, text[],
  numeric, text[], text, text, integer, date, date, integer
);
CREATE OR REPLACE FUNCTION public.search_campgrounds(q text DEFAULT NULL::text, province_aliases text[] DEFAULT NULL::text[], require_amps smallint[] DEFAULT NULL::smallint[], require_water boolean DEFAULT false, require_sewer boolean DEFAULT false, require_dump_station boolean DEFAULT false, require_driveway_type text DEFAULT NULL::text, min_rig_length numeric DEFAULT NULL::numeric, stay_kind text DEFAULT NULL::text, require_site_types text[] DEFAULT NULL::text[], max_price numeric DEFAULT NULL::numeric, require_amenity_codes text[] DEFAULT NULL::text[], filter_currency text DEFAULT NULL::text, sort_key text DEFAULT 'name'::text, result_limit integer DEFAULT 200, check_in date DEFAULT NULL::date, check_out date DEFAULT NULL::date, guest_count integer DEFAULT NULL::integer, p_adults integer DEFAULT NULL::integer, p_child_ages smallint[] DEFAULT NULL::smallint[])

RETURNS TABLE(
  id uuid,
  name text,
  description text,
  address text,
  city text,
  province text,
  country text,
  website text,
  phone text,
  latitude double precision,
  longitude double precision,
  min_price_per_night numeric,
  price_currency text,
  cover_photo text,
  average_rating numeric,
  review_count integer
)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $$
DECLARE
  v_sort text;
  v_limit integer;
  v_party_ok boolean;
  v_party_set boolean;
  v_adults integer;
  v_child_ages smallint[];
  v_guest_total integer;
BEGIN
  PERFORM public.campground_search_prepare();

  SELECT p.ok, p.party_set, p.adults, p.child_ages, p.guest_total
  INTO v_party_ok, v_party_set, v_adults, v_child_ages, v_guest_total
  FROM public.normalize_stay_party(guest_count, p_adults, p_child_ages) AS p;
  -- Invalid party fails closed (same as out-of-range guest_count): ignore it.
  IF v_party_ok IS NOT TRUE THEN
    v_party_set := false;
    v_adults := NULL;
    v_child_ages := NULL;
    v_guest_total := NULL;
  END IF;

  v_sort := CASE
    WHEN lower(btrim(coalesce(sort_key, 'name'))) IN (
      'name', 'name-desc', 'city', 'province', 'price', 'price-desc', 'rating'
    ) THEN lower(btrim(sort_key))
    ELSE 'name'
  END;
  v_limit := least(greatest(coalesce(result_limit, 200), 1), 500);

  RETURN QUERY
  WITH params AS (
    SELECT
      nullif(left(btrim(coalesce(q, '')), 100), '') AS q_raw,
      nullif(
        replace(
          replace(
            replace(
              left(btrim(coalesce(q, '')), 100),
              chr(92),
              chr(92) || chr(92)
            ),
            '%',
            chr(92) || '%'
          ),
          '_',
          chr(92) || '_'
        ),
        ''
      ) AS q_pat,
      CASE
        WHEN province_aliases IS NULL THEN NULL
        WHEN cardinality(province_aliases) = 0 THEN ARRAY[]::text[]
        WHEN cardinality(province_aliases) > 32 THEN ARRAY[]::text[]
        ELSE coalesce(
          (
            SELECT array_agg(lower(btrim(a)))
            FROM unnest(province_aliases) AS a
            WHERE btrim(a) <> ''
              AND char_length(btrim(a)) <= 100
          ),
          ARRAY[]::text[]
        )
      END AS province_aliases_norm,
      n.amps_filter,
      n.required_codes,
      coalesce(require_dump_station, false) AS require_dump,
      public.normalize_guest_amenity_ids(require_amenity_codes) AS amenity_ids,
      n.driveway_filter,
      n.min_rig,
      n.stay_kind_norm,
      n.site_types_filter,
      n.max_price_norm,
      n.check_in_norm,
      n.check_out_norm,
      n.guest_count_norm,
      (n.has_site_filters OR v_party_set) AS has_site_filters,
      (v_sort IN ('price', 'price-desc')) AS price_sort,
      -- Scope only when max_price is set (price sort alone must not hide parks).
      -- Missing → CAD; unknown → '' (matches no listing currency).
      CASE
        WHEN n.max_price_norm IS NULL THEN NULL
        WHEN public.normalize_listing_currency(search_campgrounds.filter_currency)
          IS NOT NULL
          THEN public.normalize_listing_currency(search_campgrounds.filter_currency)
        WHEN search_campgrounds.filter_currency IS NULL
          OR btrim(coalesce(search_campgrounds.filter_currency, '')) = ''
          THEN 'CAD'
        ELSE ''
      END AS price_currency_norm,
      -- Preferred currency for price-sort grouping only (not a filter): selected or CAD.
      coalesce(
        public.normalize_listing_currency(search_campgrounds.filter_currency),
        'CAD'
      ) AS sort_currency_pref
    FROM public.normalize_campground_site_filter_params(
      require_amps,
      require_water,
      require_sewer,
      require_driveway_type,
      min_rig_length,
      stay_kind,
      require_site_types,
      max_price,
      check_in,
      check_out,
      v_guest_total
    ) AS n
  ),
  base AS (
    SELECT
      c.id,
      c.name,
      c.description,
      c.address,
      c.city,
      c.province,
      c.country,
      c.currency,
      c.website,
      c.phone,
      c.cover_photo,
      CASE
        WHEN c.location IS NULL THEN NULL
        ELSE public.st_y(c.location::public.geometry)
      END AS latitude,
      CASE
        WHEN c.location IS NULL THEN NULL
        ELSE public.st_x(c.location::public.geometry)
      END AS longitude,
      p.amps_filter,
      p.required_codes,
      p.driveway_filter,
      p.min_rig,
      p.stay_kind_norm,
      p.site_types_filter,
      p.max_price_norm,
      p.check_in_norm,
      p.check_out_norm,
      p.guest_count_norm,
      p.has_site_filters,
      p.price_sort,
      p.sort_currency_pref
    FROM public.campgrounds AS c
    CROSS JOIN params AS p
    WHERE c.active = true
      AND public.campground_text_matches(c.name, c.city, c.province, p.q_pat, p.q_raw)
      AND (
        p.province_aliases_norm IS NULL
        OR lower(btrim(c.province)) = ANY (p.province_aliases_norm)
      )
      AND (
        p.price_currency_norm IS NULL
        OR c.currency = p.price_currency_norm
      )
      AND (
        NOT p.require_dump
        OR EXISTS (
          SELECT 1
          FROM public.campground_amenities AS ca
          JOIN public.amenities AS am ON am.id = ca.amenity_id
          WHERE ca.campground_id = c.id
            AND am.code = 'DUMP_STATION'
        )
      )
      AND (
        p.amenity_ids IS NOT NULL
        AND (
          cardinality(p.amenity_ids) = 0
          OR (
            SELECT count(*)::int
            FROM public.campground_amenities AS ca
            WHERE ca.campground_id = c.id
              AND ca.amenity_id = ANY (p.amenity_ids)
          ) = cardinality(p.amenity_ids)
        )
      )
  ),
  priced AS (
    SELECT
      b.*,
      CASE
        WHEN b.has_site_filters OR b.price_sort THEN
          public.campground_matching_site_min_price(
            b.id,
            b.amps_filter,
            b.required_codes,
            b.driveway_filter,
            b.min_rig,
            b.stay_kind_norm,
            b.site_types_filter,
            b.max_price_norm,
            b.check_in_norm,
            b.check_out_norm,
            b.guest_count_norm,
            CASE WHEN v_party_set THEN v_adults ELSE NULL END,
            CASE WHEN v_party_set THEN v_child_ages ELSE NULL END
          )
        ELSE NULL
      END AS min_price_early
    FROM base AS b
  ),
  rating_stats AS (
    -- Early join only for sort_key=rating (ORDER BY). Card OUT columns come from
    -- LATERAL on the limited set when not sorting by rating (perf follow-up).
    SELECT
      rs.campground_id,
      rs.average_rating,
      rs.review_count
    FROM public.v_campground_review_stats AS rs
    WHERE v_sort = 'rating'
  ),
  filtered AS (
    SELECT
      pr.*,
      s.average_rating,
      s.review_count
    FROM priced AS pr
    LEFT JOIN rating_stats AS s
      ON s.campground_id = pr.id
    WHERE NOT pr.has_site_filters
      OR pr.min_price_early IS NOT NULL
  ),
  limited AS (
    SELECT *
    FROM (
      SELECT
        f.*,
        row_number() OVER (
          ORDER BY
            -- Preferred currency first so LIMIT cannot starve other currencies (#51).
            CASE
              WHEN v_sort IN ('price', 'price-desc')
                THEN (f.currency IS DISTINCT FROM f.sort_currency_pref)::int
            END ASC,
            CASE WHEN v_sort = 'price' THEN f.min_price_early END ASC NULLS LAST,
            CASE WHEN v_sort = 'price-desc' THEN f.min_price_early END DESC NULLS LAST,
            -- A26: plain average intentional MVP; review_count secondary only (no Bayesian).
            CASE WHEN v_sort = 'rating' THEN f.average_rating END DESC NULLS LAST,
            CASE WHEN v_sort = 'rating' THEN f.review_count END DESC NULLS LAST,
            CASE WHEN v_sort = 'city' THEN lower(coalesce(f.city, '')) END ASC NULLS LAST,
            CASE WHEN v_sort = 'province' THEN lower(coalesce(f.province, '')) END ASC NULLS LAST,
            CASE WHEN v_sort = 'name-desc' THEN lower(f.name) END DESC NULLS LAST,
            lower(f.name) ASC,
            f.id ASC
        ) AS sort_rank
      FROM filtered AS f
    ) AS ranked
    WHERE sort_rank <= v_limit
  )
  SELECT
    l.id,
    l.name,
    l.description,
    l.address,
    l.city,
    l.province,
    l.country,
    l.website,
    l.phone,
    l.latitude,
    l.longitude,
    coalesce(
      l.min_price_early,
      public.campground_matching_site_min_price(
        l.id,
        ARRAY[]::smallint[],
        ARRAY[]::text[],
        NULL,
        NULL,
        NULL,
        ARRAY[]::text[],
        NULL,
        NULL,
        NULL,
        l.guest_count_norm,
        CASE WHEN v_party_set THEN v_adults ELSE NULL END,
        CASE WHEN v_party_set THEN v_child_ages ELSE NULL END
      )
    ) AS min_price_per_night,
    l.currency AS price_currency,
    l.cover_photo,
    CASE
      WHEN v_sort = 'rating' THEN l.average_rating
      ELSE card.average_rating
    END AS average_rating,
    CASE
      WHEN v_sort = 'rating' THEN coalesce(l.review_count, 0)
      ELSE coalesce(card.review_count, 0)
    END AS review_count
  FROM limited AS l
  LEFT JOIN LATERAL (
    SELECT
      count(*)::integer AS review_count,
      round(avg(r.rating)::numeric, 2) AS average_rating
    FROM public.campground_reviews AS r
    WHERE v_sort <> 'rating'
      AND r.campground_id = l.id
      AND r.hidden_at IS NULL
      AND r.booking_confirmed
  ) AS card ON true
  ORDER BY l.sort_rank;
END;
$$;

REVOKE ALL ON FUNCTION public.search_campgrounds(
  text, text[], smallint[], boolean, boolean, boolean, text, numeric, text, text[],
  numeric, text[], text, text, integer, date, date, integer, integer, smallint[]
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_campgrounds(
  text, text[], smallint[], boolean, boolean, boolean, text, numeric, text, text[],
  numeric, text[], text, text, integer, date, date, integer, integer, smallint[]
) TO authenticated, anon;
REVOKE ALL ON FUNCTION public.search_campgrounds(
  text, text[], smallint[], boolean, boolean, boolean, text, numeric, text, text[],
  numeric, text[], text, text, integer, date, date, integer, integer, smallint[]
) FROM service_role;

COMMENT ON FUNCTION public.search_campgrounds(
  text, text[], smallint[], boolean, boolean, boolean, text, numeric, text, text[],
  numeric, text[], text, text, integer, date, date, integer, integer, smallint[]
) IS
  'Guest campground search. Optional p_adults/p_child_ages price and capacity-filter '
  'per park age bands; legacy guest_count treats everyone as adults. EXECUTE anon/authenticated only.';

DROP FUNCTION IF EXISTS public.search_campgrounds_near(
  double precision, double precision, double precision, text, text[], smallint[],
  boolean, boolean, boolean, text, numeric, text, text[], numeric, text[], text,
  text, integer, date, date, integer
);
CREATE OR REPLACE FUNCTION public.search_campgrounds_near(lat double precision, lng double precision, radius_m double precision, q text DEFAULT NULL::text, province_aliases text[] DEFAULT NULL::text[], require_amps smallint[] DEFAULT NULL::smallint[], require_water boolean DEFAULT false, require_sewer boolean DEFAULT false, require_dump_station boolean DEFAULT false, require_driveway_type text DEFAULT NULL::text, min_rig_length numeric DEFAULT NULL::numeric, stay_kind text DEFAULT NULL::text, require_site_types text[] DEFAULT NULL::text[], max_price numeric DEFAULT NULL::numeric, require_amenity_codes text[] DEFAULT NULL::text[], filter_currency text DEFAULT NULL::text, sort_key text DEFAULT 'distance'::text, result_limit integer DEFAULT 200, check_in date DEFAULT NULL::date, check_out date DEFAULT NULL::date, guest_count integer DEFAULT NULL::integer, p_adults integer DEFAULT NULL::integer, p_child_ages smallint[] DEFAULT NULL::smallint[])

RETURNS TABLE(
  id uuid,
  name text,
  description text,
  address text,
  city text,
  province text,
  country text,
  website text,
  phone text,
  latitude double precision,
  longitude double precision,
  distance_m double precision,
  min_price_per_night numeric,
  price_currency text,
  cover_photo text,
  average_rating numeric,
  review_count integer
)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $$
DECLARE
  v_sort text;
  v_limit integer;
  v_party_ok boolean;
  v_party_set boolean;
  v_adults integer;
  v_child_ages smallint[];
  v_guest_total integer;
BEGIN
  PERFORM public.campground_search_prepare();

  SELECT p.ok, p.party_set, p.adults, p.child_ages, p.guest_total
  INTO v_party_ok, v_party_set, v_adults, v_child_ages, v_guest_total
  FROM public.normalize_stay_party(search_campgrounds_near.guest_count, p_adults, p_child_ages) AS p;
  -- Invalid party fails closed (same as out-of-range guest_count): ignore it.
  IF v_party_ok IS NOT TRUE THEN
    v_party_set := false;
    v_adults := NULL;
    v_child_ages := NULL;
    v_guest_total := NULL;
  END IF;

  v_sort := CASE
    WHEN lower(btrim(coalesce(sort_key, 'distance'))) IN (
      'distance', 'name', 'name-desc', 'city', 'province', 'price', 'price-desc', 'rating'
    ) THEN lower(btrim(coalesce(sort_key, 'distance')))
    ELSE 'distance'
  END;
  v_limit := least(greatest(coalesce(result_limit, 200), 1), 500);

  RETURN QUERY
  WITH params AS (
    SELECT
      search_campgrounds_near.lat AS lat,
      search_campgrounds_near.lng AS lng,
      search_campgrounds_near.radius_m AS radius_raw,
      nullif(left(btrim(coalesce(search_campgrounds_near.q, '')), 100), '') AS q_raw,
      nullif(
        replace(
          replace(
            replace(
              left(btrim(coalesce(search_campgrounds_near.q, '')), 100),
              chr(92),
              chr(92) || chr(92)
            ),
            '%',
            chr(92) || '%'
          ),
          '_',
          chr(92) || '_'
        ),
        ''
      ) AS q_pat,
      CASE
        WHEN search_campgrounds_near.province_aliases IS NULL THEN NULL
        WHEN cardinality(search_campgrounds_near.province_aliases) = 0 THEN ARRAY[]::text[]
        WHEN cardinality(search_campgrounds_near.province_aliases) > 32 THEN ARRAY[]::text[]
        ELSE coalesce(
          (
            SELECT array_agg(lower(btrim(a)))
            FROM unnest(search_campgrounds_near.province_aliases) AS a
            WHERE btrim(a) <> ''
              AND char_length(btrim(a)) <= 100
          ),
          ARRAY[]::text[]
        )
      END AS province_aliases_norm,
      n.amps_filter,
      n.required_codes,
      coalesce(search_campgrounds_near.require_dump_station, false) AS require_dump,
      public.normalize_guest_amenity_ids(
        search_campgrounds_near.require_amenity_codes
      ) AS amenity_ids,
      n.driveway_filter,
      n.min_rig,
      n.stay_kind_norm,
      n.site_types_filter,
      n.max_price_norm,
      n.check_in_norm,
      n.check_out_norm,
      n.guest_count_norm,
      (n.has_site_filters OR v_party_set) AS has_site_filters,
      (v_sort IN ('price', 'price-desc')) AS price_sort,
      CASE
        WHEN n.max_price_norm IS NULL THEN NULL
        WHEN public.normalize_listing_currency(search_campgrounds_near.filter_currency)
          IS NOT NULL
          THEN public.normalize_listing_currency(search_campgrounds_near.filter_currency)
        WHEN search_campgrounds_near.filter_currency IS NULL
          OR btrim(coalesce(search_campgrounds_near.filter_currency, '')) = ''
          THEN 'CAD'
        ELSE ''
      END AS price_currency_norm,
      coalesce(
        public.normalize_listing_currency(search_campgrounds_near.filter_currency),
        'CAD'
      ) AS sort_currency_pref
    FROM public.normalize_campground_site_filter_params(
      search_campgrounds_near.require_amps,
      search_campgrounds_near.require_water,
      search_campgrounds_near.require_sewer,
      search_campgrounds_near.require_driveway_type,
      search_campgrounds_near.min_rig_length,
      search_campgrounds_near.stay_kind,
      search_campgrounds_near.require_site_types,
      search_campgrounds_near.max_price,
      search_campgrounds_near.check_in,
      search_campgrounds_near.check_out,
      v_guest_total
    ) AS n
  ),
  origin AS (
    SELECT
      public.ST_SetSRID(
        public.ST_MakePoint(p.lng, p.lat),
        4326
      )::public.geography AS geog,
      least(greatest(p.radius_raw, 0), 1000000) AS radius_m,
      p.q_pat,
      p.q_raw,
      p.province_aliases_norm,
      p.amps_filter,
      p.required_codes,
      p.require_dump,
      p.amenity_ids,
      p.driveway_filter,
      p.min_rig,
      p.stay_kind_norm,
      p.site_types_filter,
      p.max_price_norm,
      p.check_in_norm,
      p.check_out_norm,
      p.guest_count_norm,
      p.has_site_filters,
      p.price_sort,
      p.price_currency_norm,
      p.sort_currency_pref
    FROM params AS p
    WHERE p.lat IS NOT NULL
      AND p.lng IS NOT NULL
      AND p.radius_raw IS NOT NULL
      AND p.lat NOT IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)
      AND p.lng NOT IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)
      AND p.radius_raw NOT IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)
      AND p.lat BETWEEN -90 AND 90
      AND p.lng BETWEEN -180 AND 180
      AND NOT (p.lat = 0 AND p.lng = 0)
  ),
  base AS (
    SELECT
      c.id,
      c.name,
      c.description,
      c.address,
      c.city,
      c.province,
      c.country,
      c.currency,
      c.website,
      c.phone,
      c.cover_photo,
      public.st_y(c.location::public.geometry) AS latitude,
      public.st_x(c.location::public.geometry) AS longitude,
      public.ST_Distance(c.location, o.geog) AS distance_m,
      o.amps_filter,
      o.required_codes,
      o.driveway_filter,
      o.min_rig,
      o.stay_kind_norm,
      o.site_types_filter,
      o.max_price_norm,
      o.check_in_norm,
      o.check_out_norm,
      o.guest_count_norm,
      o.has_site_filters,
      o.price_sort,
      o.sort_currency_pref
    FROM public.campgrounds AS c
    CROSS JOIN origin AS o
    WHERE c.active = true
      AND c.location IS NOT NULL
      AND public.ST_DWithin(c.location, o.geog, o.radius_m)
      AND public.campground_text_matches(c.name, c.city, c.province, o.q_pat, o.q_raw)
      AND (
        o.province_aliases_norm IS NULL
        OR lower(btrim(c.province)) = ANY (o.province_aliases_norm)
      )
      AND (
        o.price_currency_norm IS NULL
        OR c.currency = o.price_currency_norm
      )
      AND (
        NOT o.require_dump
        OR EXISTS (
          SELECT 1
          FROM public.campground_amenities AS ca
          JOIN public.amenities AS am ON am.id = ca.amenity_id
          WHERE ca.campground_id = c.id
            AND am.code = 'DUMP_STATION'
        )
      )
      AND (
        o.amenity_ids IS NOT NULL
        AND (
          cardinality(o.amenity_ids) = 0
          OR (
            SELECT count(*)::int
            FROM public.campground_amenities AS ca
            WHERE ca.campground_id = c.id
              AND ca.amenity_id = ANY (o.amenity_ids)
          ) = cardinality(o.amenity_ids)
        )
      )
  ),
  priced AS (
    SELECT
      b.*,
      CASE
        WHEN b.has_site_filters OR b.price_sort THEN
          public.campground_matching_site_min_price(
            b.id,
            b.amps_filter,
            b.required_codes,
            b.driveway_filter,
            b.min_rig,
            b.stay_kind_norm,
            b.site_types_filter,
            b.max_price_norm,
            b.check_in_norm,
            b.check_out_norm,
            b.guest_count_norm,
            CASE WHEN v_party_set THEN v_adults ELSE NULL END,
            CASE WHEN v_party_set THEN v_child_ages ELSE NULL END
          )
        ELSE NULL
      END AS min_price_early
    FROM base AS b
  ),
  rating_stats AS (
    -- Early join only for sort_key=rating (ORDER BY). Card OUT columns come from
    -- LATERAL on the limited set when not sorting by rating (perf follow-up).
    SELECT
      rs.campground_id,
      rs.average_rating,
      rs.review_count
    FROM public.v_campground_review_stats AS rs
    WHERE v_sort = 'rating'
  ),
  filtered AS (
    SELECT
      pr.*,
      s.average_rating,
      s.review_count
    FROM priced AS pr
    LEFT JOIN rating_stats AS s
      ON s.campground_id = pr.id
    WHERE NOT pr.has_site_filters
      OR pr.min_price_early IS NOT NULL
  ),
  limited AS (
    SELECT *
    FROM (
      SELECT
        f.*,
        row_number() OVER (
          ORDER BY
            CASE
              WHEN v_sort IN ('price', 'price-desc')
                THEN (f.currency IS DISTINCT FROM f.sort_currency_pref)::int
            END ASC,
            CASE WHEN v_sort = 'price' THEN f.min_price_early END ASC NULLS LAST,
            CASE WHEN v_sort = 'price-desc' THEN f.min_price_early END DESC NULLS LAST,
            -- A26: plain average intentional MVP; review_count secondary only (no Bayesian).
            CASE WHEN v_sort = 'rating' THEN f.average_rating END DESC NULLS LAST,
            CASE WHEN v_sort = 'rating' THEN f.review_count END DESC NULLS LAST,
            CASE WHEN v_sort = 'city' THEN lower(coalesce(f.city, '')) END ASC NULLS LAST,
            CASE WHEN v_sort = 'province' THEN lower(coalesce(f.province, '')) END ASC NULLS LAST,
            CASE WHEN v_sort = 'name' THEN lower(f.name) END ASC NULLS LAST,
            CASE WHEN v_sort = 'name-desc' THEN lower(f.name) END DESC NULLS LAST,
            CASE WHEN v_sort = 'distance' THEN f.distance_m END ASC NULLS LAST,
            CASE WHEN v_sort <> 'distance' THEN f.distance_m END ASC NULLS LAST,
            lower(f.name) ASC,
            f.id ASC
        ) AS sort_rank
      FROM filtered AS f
    ) AS ranked
    WHERE sort_rank <= v_limit
  )
  SELECT
    l.id,
    l.name,
    l.description,
    l.address,
    l.city,
    l.province,
    l.country,
    l.website,
    l.phone,
    l.latitude,
    l.longitude,
    l.distance_m,
    coalesce(
      l.min_price_early,
      public.campground_matching_site_min_price(
        l.id,
        ARRAY[]::smallint[],
        ARRAY[]::text[],
        NULL,
        NULL,
        NULL,
        ARRAY[]::text[],
        NULL,
        NULL,
        NULL,
        l.guest_count_norm,
        CASE WHEN v_party_set THEN v_adults ELSE NULL END,
        CASE WHEN v_party_set THEN v_child_ages ELSE NULL END
      )
    ) AS min_price_per_night,
    l.currency AS price_currency,
    l.cover_photo,
    CASE
      WHEN v_sort = 'rating' THEN l.average_rating
      ELSE card.average_rating
    END AS average_rating,
    CASE
      WHEN v_sort = 'rating' THEN coalesce(l.review_count, 0)
      ELSE coalesce(card.review_count, 0)
    END AS review_count
  FROM limited AS l
  LEFT JOIN LATERAL (
    SELECT
      count(*)::integer AS review_count,
      round(avg(r.rating)::numeric, 2) AS average_rating
    FROM public.campground_reviews AS r
    WHERE v_sort <> 'rating'
      AND r.campground_id = l.id
      AND r.hidden_at IS NULL
      AND r.booking_confirmed
  ) AS card ON true
  ORDER BY l.sort_rank;
END;
$$;

REVOKE ALL ON FUNCTION public.search_campgrounds_near(
  double precision, double precision, double precision, text, text[], smallint[],
  boolean, boolean, boolean, text, numeric, text, text[], numeric, text[], text,
  text, integer, date, date, integer, integer, smallint[]
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_campgrounds_near(
  double precision, double precision, double precision, text, text[], smallint[],
  boolean, boolean, boolean, text, numeric, text, text[], numeric, text[], text,
  text, integer, date, date, integer, integer, smallint[]
) TO authenticated, anon;
REVOKE ALL ON FUNCTION public.search_campgrounds_near(
  double precision, double precision, double precision, text, text[], smallint[],
  boolean, boolean, boolean, text, numeric, text, text[], numeric, text[], text,
  text, integer, date, date, integer, integer, smallint[]
) FROM service_role;

COMMENT ON FUNCTION public.search_campgrounds_near(
  double precision, double precision, double precision, text, text[], smallint[],
  boolean, boolean, boolean, text, numeric, text, text[], numeric, text[], text,
  text, integer, date, date, integer, integer, smallint[]
) IS
  'Guest near search. Radius clamped to 1000 km. Optional p_adults/p_child_ages '
  'price and capacity-filter per park age bands; legacy guest_count treats everyone as adults.';

-- ---------------------------------------------------------------------------
-- create_booking + occupancy
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.create_booking(uuid, date, date, uuid, integer);

CREATE OR REPLACE FUNCTION public.create_booking(
  p_site_id uuid,
  p_check_in date,
  p_check_out date,
  p_user_id uuid DEFAULT NULL::uuid,
  p_guests integer DEFAULT NULL,
  p_adults integer DEFAULT NULL,
  p_child_ages smallint[] DEFAULT NULL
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
  v_campground_id uuid;
  v_row public.bookings%ROWTYPE;
  v_earliest date;
  v_party record;
  v_bands jsonb;
  v_capacity integer;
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
    s.campground_id,
    c.active,
    ct.name,
    c.commission_value
  INTO
    v_price_per_night,
    v_pricing_rules,
    v_min_stay,
    v_max_guests,
    v_campground_id,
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

  v_total := public.site_stay_total_price(
    v_price_per_night,
    coalesce(v_pricing_rules, '{}'::jsonb),
    p_check_in,
    p_check_out,
    CASE WHEN v_party.party_set THEN v_party.guest_total ELSE NULL END,
    CASE WHEN v_party.party_set THEN v_party.adults ELSE NULL END,
    CASE WHEN v_party.party_set THEN v_party.child_ages ELSE NULL END,
    v_bands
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
    adult_count,
    child_ages,
    age_bands_snapshot,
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
    CASE WHEN v_party.party_set THEN v_party.guest_total ELSE NULL END,
    CASE WHEN v_party.party_set THEN v_party.adults ELSE NULL END,
    CASE WHEN v_party.party_set THEN v_party.child_ages ELSE NULL END,
    v_bands,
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

COMMENT ON FUNCTION public.create_booking(
  uuid, date, date, uuid, integer, integer, smallint[]
) IS
  'D5/A23/A25/#143/#162: pending hold. Persists adult_count, child_ages, and '
  'age_bands_snapshot. Legacy p_guests treats everyone as adults. Party args '
  'validate ages 0..17, max 8 children, total 1..20, at least 1 adult. '
  'Capacity uses counts_toward_capacity when the park has bands.';

REVOKE ALL ON FUNCTION public.create_booking(
  uuid, date, date, uuid, integer, integer, smallint[]
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_booking(
  uuid, date, date, uuid, integer, integer, smallint[]
) TO authenticated, service_role;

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
              WHEN b.check_in >= p_from AND b.check_out <= p_to THEN
                b.total_price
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
                        b.age_bands_snapshot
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
                        b.guest_count::integer,
                        b.adult_count::integer,
                        b.child_ages,
                        b.age_bands_snapshot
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
  'Confirmed revenue: fully-inside stays = total_price; edge stays attributed via '
  'booking snapshots including adult_count, child_ages, and age_bands_snapshot '
  'so child fees stay frozen. Legacy rows without party snapshots fall back to '
  'guest_count as adults. Requires can_manage_campground. Cap 366.';

COMMIT;

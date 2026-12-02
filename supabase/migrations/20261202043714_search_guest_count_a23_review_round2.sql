-- #97 round-2: reject NaN/Infinity in per-person SQL (TS positiveFinite parity);
-- bookings.guest_count CHECK uses guest_count_min/max().

BEGIN;

CREATE OR REPLACE FUNCTION public.site_per_person_surcharge(
  p_rules jsonb,
  p_guests integer
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_guests integer;
  v_key text;
  v_per jsonb;
  v_amount numeric;
  v_included_num numeric;
  v_included integer;
  v_extra integer;
  v_min integer := public.guest_count_min();
  v_max integer := public.guest_count_max();
BEGIN
  IF p_guests IS NULL OR p_guests < v_min OR p_guests > v_max THEN
    RETURN 0;
  END IF;
  v_guests := p_guests;

  IF p_rules IS NULL
     OR jsonb_typeof(p_rules) IS DISTINCT FROM 'object'
     OR p_rules = '{}'::jsonb THEN
    RETURN 0;
  END IF;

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
    -- TS positiveFinite: reject <=0, NaN, ±Infinity (NaN fails both <=0 and >0).
    IF v_amount IS NULL
       OR v_amount <= 0
       OR v_amount = 'NaN'::numeric
       OR v_amount = 'Infinity'::numeric
       OR v_amount = '-Infinity'::numeric THEN
      CONTINUE;
    END IF;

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
    ELSIF v_included_num > v_max THEN
      v_included := v_max;
    ELSE
      v_included := floor(v_included_num)::integer;
    END IF;

    v_extra := GREATEST(0, v_guests - v_included);
    IF v_extra = 0 THEN
      RETURN 0;
    END IF;
    RETURN round(v_extra * v_amount, 2);
  END LOOP;

  RETURN 0;
END;
$$;

COMMENT ON FUNCTION public.site_per_person_surcharge(jsonb, integer) IS
  'Extra nightly amount from perPerson/per_person/per-person when guests set. '
  'First usable finite amount (>0, not NaN/±Infinity); included clamped to '
  '[0, guest_count_max()]. 0 when N/A. Keep TS positiveFinite in sync.';

CREATE OR REPLACE FUNCTION public.site_pricing_rules_has_per_person(p_rules jsonb)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_key text;
  v_per jsonb;
  v_amount numeric;
BEGIN
  IF p_rules IS NULL
     OR jsonb_typeof(p_rules) IS DISTINCT FROM 'object' THEN
    RETURN false;
  END IF;
  FOREACH v_key IN ARRAY ARRAY['perPerson', 'per_person', 'per-person']
  LOOP
    IF NOT (p_rules ? v_key) THEN
      CONTINUE;
    END IF;
    v_per := p_rules -> v_key;
    IF jsonb_typeof(v_per) IS DISTINCT FROM 'object' THEN
      CONTINUE;
    END IF;
    BEGIN
      v_amount := NULLIF(v_per ->> 'amount', '')::numeric;
    EXCEPTION
      WHEN others THEN
        v_amount := NULL;
    END;
    IF v_amount IS NOT NULL
       AND v_amount > 0
       AND v_amount IS DISTINCT FROM 'NaN'::numeric
       AND v_amount IS DISTINCT FROM 'Infinity'::numeric
       AND v_amount IS DISTINCT FROM '-Infinity'::numeric THEN
      RETURN true;
    END IF;
  END LOOP;
  RETURN false;
END;
$$;

COMMENT ON FUNCTION public.site_pricing_rules_has_per_person(jsonb) IS
  'True when pricing_rules has a usable finite per-person amount (any alias).';

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_guest_count_range;

ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_guest_count_range
  CHECK (
    guest_count IS NULL
    OR (
      guest_count >= public.guest_count_min()
      AND guest_count <= public.guest_count_max()
    )
  );

COMMENT ON COLUMN public.bookings.guest_count IS
  'Party size used for per-person pricing at create_booking (A23/#97). '
  'NULL when no per-person rules / not provided. '
  'Range guest_count_min()..guest_count_max().';

COMMIT;

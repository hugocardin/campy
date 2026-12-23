-- Issue 167 slice 1: with age bands, a zero/non-positive perPerson-style
-- amount must not short-circuit a later alias that has a usable surcharge.
-- Included slots from a lone amount=0 object are still kept (#166).
-- Leave issue 167 open.

BEGIN;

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
  v_key_amount numeric;
  v_included_num numeric;
  v_included integer := 0;
  v_fallback_included integer := 0;
  v_saw_fallback boolean := false;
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

  -- Alias order matches site_per_person_surcharge. A usable positive amount
  -- wins. Zero/non-positive/non-finite amounts keep looking at later keys,
  -- while remembering included slots from the first such object so
  -- {"perPerson":{"included":4,"amount":0}} still covers included children.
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

      v_key_amount := NULL;
      BEGIN
        v_key_amount := NULLIF(v_per ->> 'amount', '')::numeric;
      EXCEPTION
        WHEN others THEN
          v_key_amount := NULL;
      END;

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

      IF v_key_amount IS NOT NULL
         AND v_key_amount > 0
         AND v_key_amount IS DISTINCT FROM 'NaN'::numeric
         AND v_key_amount IS DISTINCT FROM 'Infinity'::numeric
         AND v_key_amount IS DISTINCT FROM '-Infinity'::numeric THEN
        v_amount := v_key_amount;
        EXIT;
      END IF;

      IF NOT v_saw_fallback THEN
        v_fallback_included := v_included;
        v_saw_fallback := true;
      END IF;
    END LOOP;
  END IF;

  IF v_amount IS NULL
     OR v_amount <= 0
     OR v_amount = 'NaN'::numeric
     OR v_amount = 'Infinity'::numeric
     OR v_amount = '-Infinity'::numeric THEN
    v_amount := 0;
    IF v_saw_fallback THEN
      v_included := v_fallback_included;
    END IF;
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
  'the first usable perPerson alias after included slots; children pay band '
  'nightly_amount unless an included slot remains (highest child rate first). '
  'Zero/non-positive alias amounts do not hide a later usable key.';

COMMIT;

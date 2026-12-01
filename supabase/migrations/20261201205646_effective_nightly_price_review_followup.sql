-- #95 review follow-up: base guard on {} fast path (TS parity for negative base).

BEGIN;

CREATE OR REPLACE FUNCTION public.site_effective_nightly_price(
  p_base numeric,
  p_rules jsonb,
  p_check_in date DEFAULT NULL,
  p_check_out date DEFAULT NULL
)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_base IS NULL OR p_base < 0 THEN NULL
    WHEN p_check_in IS NULL AND p_check_out IS NULL THEN round(p_base, 2)
    WHEN p_check_in IS NULL OR p_check_out IS NULL OR p_check_out <= p_check_in
      OR (p_check_out - p_check_in) > public.booking_max_nights()
      THEN NULL
    -- Empty rules → base (avg of base nights).
    WHEN p_rules IS NULL
      OR jsonb_typeof(p_rules) IS DISTINCT FROM 'object'
      OR p_rules = '{}'::jsonb
      THEN round(p_base, 2)
    ELSE round(
      public.site_stay_total_price(p_base, p_rules, p_check_in, p_check_out)
        / (p_check_out - p_check_in),
      2
    )
  END;
$$;

COMMENT ON FUNCTION public.site_effective_nightly_price(numeric, jsonb, date, date) IS
  'Average nightly for [check_in, check_out); base when both dates null or rules {}. '
  'NULL when base < 0, or window invalid/too long. Used by search when stay dates set.';

COMMIT;

-- Issue 231: owner plans, pay-at-park amounts, deposit refund rules,
-- and no-show / paid-at-park marking. No Stripe checkout.
-- Leave the issue open. Apply this file only after merge.
-- Do not apply to shared/live Supabase from this PR.

BEGIN;

-- ---------------------------------------------------------------------------
-- Lookups and settings
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.owner_plans (
  code text PRIMARY KEY,
  CONSTRAINT owner_plans_code_chk CHECK (code IN ('starter', 'standard', 'pro'))
);

COMMENT ON TABLE public.owner_plans IS
  'Owner membership plans (#231): starter | standard | pro. '
  'Fees live in owner_plan_fees so they stay platform-admin settings.';

INSERT INTO public.owner_plans (code) VALUES
  ('starter'),
  ('standard'),
  ('pro')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.owner_plan_fees (
  plan_code text NOT NULL REFERENCES public.owner_plans (code),
  currency text NOT NULL,
  monthly_fee numeric(10, 2) NOT NULL,
  commission_percent numeric(5, 2) NOT NULL,
  minimum_fee numeric(10, 2) NOT NULL,
  is_placeholder boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (plan_code, currency),
  CONSTRAINT owner_plan_fees_currency_chk CHECK (currency IN ('CAD', 'USD', 'MXN')),
  CONSTRAINT owner_plan_fees_monthly_nonneg_chk CHECK (
    monthly_fee >= 0 AND monthly_fee <> 'NaN'::numeric
  ),
  CONSTRAINT owner_plan_fees_percent_chk CHECK (
    commission_percent >= 0
    AND commission_percent <= 100
    AND commission_percent <> 'NaN'::numeric
  ),
  CONSTRAINT owner_plan_fees_minimum_nonneg_chk CHECK (
    minimum_fee >= 0 AND minimum_fee <> 'NaN'::numeric
  ),
  CONSTRAINT owner_plan_fees_zero_rate_min_chk CHECK (
    commission_percent > 0 OR minimum_fee = 0
  )
);

COMMENT ON TABLE public.owner_plan_fees IS
  'Per-plan monthly fee, commission percent, and minimum Campy fee per currency (#231). '
  'Seed rows are placeholders until go-live prices are chosen. '
  'Commission on a booking is max(rate × stay total, minimum fee), capped at the stay total. '
  'Pro commission percent 0 stores a 0 Campy cut.';

COMMENT ON COLUMN public.owner_plan_fees.is_placeholder IS
  'True while the seeded amounts are placeholders, not go-live prices.';

-- Placeholder seeds. Replace before go-live; amounts must cover card fees.
INSERT INTO public.owner_plan_fees (
  plan_code, currency, monthly_fee, commission_percent, minimum_fee, is_placeholder
)
SELECT p.code, c.currency, v.monthly_fee, v.commission_percent, v.minimum_fee, true
FROM (
  VALUES
    ('starter', 0.00, 12.00, 4.00),
    ('standard', 29.00, 8.00, 3.00),
    ('pro', 79.00, 0.00, 0.00)
) AS v(code, monthly_fee, commission_percent, minimum_fee)
JOIN public.owner_plans AS p ON p.code = v.code
CROSS JOIN (VALUES ('CAD'), ('USD'), ('MXN')) AS c(currency)
ON CONFLICT (plan_code, currency) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.deposit_refund_rules (
  country text PRIMARY KEY,
  grace_hours integer NOT NULL,
  min_days_before_stay integer NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT deposit_refund_rules_country_chk CHECK (country IN ('CA', 'US', 'MX')),
  CONSTRAINT deposit_refund_rules_grace_chk CHECK (grace_hours >= 0 AND grace_hours <= 8760),
  CONSTRAINT deposit_refund_rules_days_chk CHECK (
    min_days_before_stay >= 0 AND min_days_before_stay <= 365
  )
);

COMMENT ON TABLE public.deposit_refund_rules IS
  'Per-country pay-at-park deposit refund rules (#231). Deposit is non-refundable by default. '
  'Guest cancel refunds the deposit only inside grace_hours after booking and only when '
  'check-in is more than min_days_before_stay away. Owner cancel is always refundable.';

INSERT INTO public.deposit_refund_rules (country, grace_hours, min_days_before_stay)
VALUES
  ('CA', 24, 7),
  ('US', 24, 7),
  ('MX', 24, 7)
ON CONFLICT (country) DO NOTHING;

ALTER TABLE public.owner_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.owner_plan_fees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deposit_refund_rules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS owner_plans_select_authenticated ON public.owner_plans;
CREATE POLICY owner_plans_select_authenticated
  ON public.owner_plans FOR SELECT TO authenticated
  USING (true);

DROP POLICY IF EXISTS owner_plan_fees_select_authenticated ON public.owner_plan_fees;
CREATE POLICY owner_plan_fees_select_authenticated
  ON public.owner_plan_fees FOR SELECT TO authenticated
  USING (true);

DROP POLICY IF EXISTS owner_plan_fees_write_platform_admin ON public.owner_plan_fees;
CREATE POLICY owner_plan_fees_write_platform_admin
  ON public.owner_plan_fees FOR UPDATE TO authenticated
  USING ((SELECT public.is_platform_admin()))
  WITH CHECK ((SELECT public.is_platform_admin()));

DROP POLICY IF EXISTS deposit_refund_rules_select_public ON public.deposit_refund_rules;
CREATE POLICY deposit_refund_rules_select_public
  ON public.deposit_refund_rules FOR SELECT TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS deposit_refund_rules_write_platform_admin ON public.deposit_refund_rules;
CREATE POLICY deposit_refund_rules_write_platform_admin
  ON public.deposit_refund_rules FOR UPDATE TO authenticated
  USING ((SELECT public.is_platform_admin()))
  WITH CHECK ((SELECT public.is_platform_admin()));

REVOKE ALL ON TABLE public.owner_plans FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.owner_plan_fees FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.deposit_refund_rules FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.owner_plans TO authenticated;
GRANT SELECT ON TABLE public.owner_plan_fees TO authenticated;
GRANT UPDATE (
  monthly_fee, commission_percent, minimum_fee, is_placeholder, updated_at
) ON TABLE public.owner_plan_fees TO authenticated;
GRANT SELECT ON TABLE public.deposit_refund_rules TO anon, authenticated;
GRANT UPDATE (
  grace_hours, min_days_before_stay, updated_at
) ON TABLE public.deposit_refund_rules TO authenticated;
GRANT ALL ON TABLE public.owner_plans TO service_role;
GRANT ALL ON TABLE public.owner_plan_fees TO service_role;
GRANT ALL ON TABLE public.deposit_refund_rules TO service_role;

-- ---------------------------------------------------------------------------
-- Campground plan + payment mode
-- ---------------------------------------------------------------------------

ALTER TABLE public.campgrounds
  ADD COLUMN IF NOT EXISTS plan_code text NOT NULL DEFAULT 'starter',
  ADD COLUMN IF NOT EXISTS payment_mode text NOT NULL DEFAULT 'online';

ALTER TABLE public.campgrounds
  DROP CONSTRAINT IF EXISTS campgrounds_plan_code_fkey;
ALTER TABLE public.campgrounds
  ADD CONSTRAINT campgrounds_plan_code_fkey
  FOREIGN KEY (plan_code) REFERENCES public.owner_plans (code);

ALTER TABLE public.campgrounds
  DROP CONSTRAINT IF EXISTS campgrounds_payment_mode_chk;
ALTER TABLE public.campgrounds
  ADD CONSTRAINT campgrounds_payment_mode_chk
  CHECK (payment_mode IN ('online', 'pay_at_park', 'both'));

COMMENT ON COLUMN public.campgrounds.plan_code IS
  'Owner plan (#231). Default starter. Platform admin only. Booking commission uses this plan.';
COMMENT ON COLUMN public.campgrounds.payment_mode IS
  'online | pay_at_park | both (#231). Platform admin only.';

CREATE INDEX IF NOT EXISTS campgrounds_plan_code_idx
  ON public.campgrounds (plan_code);

GRANT SELECT (plan_code, payment_mode) ON TABLE public.campgrounds TO anon, authenticated;
GRANT INSERT (plan_code, payment_mode), UPDATE (plan_code, payment_mode)
  ON TABLE public.campgrounds TO authenticated;

-- ---------------------------------------------------------------------------
-- Booking snapshot columns
-- ---------------------------------------------------------------------------

INSERT INTO public.booking_statuses (id, name)
SELECT 6, 'no_show'
WHERE NOT EXISTS (
  SELECT 1
  FROM public.booking_statuses AS bs
  WHERE bs.id = 6 OR bs.name = 'no_show'
);

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS payment_mode text,
  ADD COLUMN IF NOT EXISTS plan_code text,
  ADD COLUMN IF NOT EXISTS deposit_amount numeric(10, 2),
  ADD COLUMN IF NOT EXISTS amount_due_at_park numeric(10, 2),
  ADD COLUMN IF NOT EXISTS paid_at_park_at timestamptz,
  ADD COLUMN IF NOT EXISTS deposit_refund_due boolean NOT NULL DEFAULT false;

UPDATE public.bookings
SET
  payment_mode = coalesce(payment_mode, 'online'),
  plan_code = coalesce(plan_code, 'starter'),
  deposit_amount = coalesce(deposit_amount, 0),
  amount_due_at_park = coalesce(amount_due_at_park, 0)
WHERE payment_mode IS NULL
   OR plan_code IS NULL
   OR deposit_amount IS NULL
   OR amount_due_at_park IS NULL;

ALTER TABLE public.bookings
  ALTER COLUMN payment_mode SET DEFAULT 'online',
  ALTER COLUMN plan_code SET DEFAULT 'starter',
  ALTER COLUMN deposit_amount SET DEFAULT 0,
  ALTER COLUMN amount_due_at_park SET DEFAULT 0,
  ALTER COLUMN payment_mode SET NOT NULL,
  ALTER COLUMN plan_code SET NOT NULL,
  ALTER COLUMN deposit_amount SET NOT NULL,
  ALTER COLUMN amount_due_at_park SET NOT NULL;

ALTER TABLE public.bookings DROP CONSTRAINT IF EXISTS bookings_payment_mode_chk;
ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_payment_mode_chk
  CHECK (payment_mode IN ('online', 'pay_at_park'));

ALTER TABLE public.bookings DROP CONSTRAINT IF EXISTS bookings_plan_code_fkey;
ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_plan_code_fkey
  FOREIGN KEY (plan_code) REFERENCES public.owner_plans (code);

ALTER TABLE public.bookings DROP CONSTRAINT IF EXISTS bookings_deposit_nonneg_chk;
ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_deposit_nonneg_chk
  CHECK (
    deposit_amount >= 0
    AND deposit_amount <> 'NaN'::numeric
    AND amount_due_at_park >= 0
    AND amount_due_at_park <> 'NaN'::numeric
  );

COMMENT ON COLUMN public.bookings.payment_mode IS
  'Resolved booking payment mode (#231): online or pay_at_park. Park mode both requires a guest choice.';
COMMENT ON COLUMN public.bookings.plan_code IS
  'Campground plan snapshotted at booking (#231). Commission comes from this plan.';
COMMENT ON COLUMN public.bookings.deposit_amount IS
  'Amount due online at booking (#231). Pay-at-park Starter/Standard: Campy commission. Pro pay-at-park and online: 0 until Phase F checkout.';
COMMENT ON COLUMN public.bookings.amount_due_at_park IS
  'Amount the guest pays at the campground (#231). Pay-at-park: stay total minus deposit.';
COMMENT ON COLUMN public.bookings.paid_at_park_at IS
  'When park ops marked a pay-at-park booking paid at the campground (#231).';
COMMENT ON COLUMN public.bookings.deposit_refund_due IS
  'True when a cancelled pay-at-park deposit is flagged refundable (#231). No Stripe refund in this issue.';
COMMENT ON COLUMN public.bookings.commission_amount IS
  'Campy cut snapshotted at booking from the campground plan (#231): max(rate × stay total, minimum fee).';

GRANT SELECT (
  payment_mode,
  plan_code,
  deposit_amount,
  amount_due_at_park,
  paid_at_park_at,
  deposit_refund_due
) ON TABLE public.bookings TO authenticated;

ALTER TABLE public.booking_cancellations
  ADD COLUMN IF NOT EXISTS deposit_refundable boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.booking_cancellations.deposit_refundable IS
  'True when this cancel flags the pay-at-park deposit as refundable (#231).';

GRANT SELECT (deposit_refundable)
  ON TABLE public.booking_cancellations TO authenticated;

-- ---------------------------------------------------------------------------
-- Amount helpers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.campy_plan_commission(
  p_plan_code text,
  p_currency text,
  p_total numeric
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_percent numeric(5, 2);
  v_minimum numeric(10, 2);
  v_currency text;
  v_commission numeric(10, 2);
BEGIN
  IF p_total IS NULL OR p_total < 0 OR p_total = 'NaN'::numeric THEN
    RETURN 0;
  END IF;

  v_currency := public.normalize_listing_currency(p_currency);
  IF v_currency IS NULL THEN
    v_currency := 'CAD';
  END IF;

  SELECT f.commission_percent, f.minimum_fee
    INTO v_percent, v_minimum
  FROM public.owner_plan_fees AS f
  WHERE f.plan_code = coalesce(nullif(btrim(p_plan_code), ''), 'starter')
    AND f.currency = v_currency;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'owner plan fees missing'
      USING ERRCODE = 'P0001',
            DETAIL = 'plan_fees_missing';
  END IF;

  IF coalesce(v_percent, 0) = 0 THEN
    RETURN 0;
  END IF;

  v_commission := round(p_total * v_percent / 100.0, 2);
  IF v_commission < coalesce(v_minimum, 0) THEN
    v_commission := v_minimum;
  END IF;
  IF v_commission > p_total THEN
    v_commission := round(p_total, 2);
  END IF;
  RETURN v_commission;
END;
$$;

COMMENT ON FUNCTION public.campy_plan_commission(text, text, numeric) IS
  'Campy cut for a stay (#231): 0 when the plan commission percent is 0; otherwise '
  'max(round(total × percent, 2), minimum fee), capped at the stay total.';

REVOKE ALL ON FUNCTION public.campy_plan_commission(text, text, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.campy_plan_commission(text, text, numeric)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.campy_resolve_booking_payment_mode(
  p_park_mode text,
  p_requested text
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_park text := lower(btrim(coalesce(p_park_mode, 'online')));
  v_req text := lower(btrim(coalesce(p_requested, '')));
BEGIN
  IF v_park = 'online' THEN
    RETURN 'online';
  END IF;
  IF v_park = 'pay_at_park' THEN
    RETURN 'pay_at_park';
  END IF;
  IF v_park = 'both' THEN
    IF v_req IN ('online', 'pay_at_park') THEN
      RETURN v_req;
    END IF;
    RAISE EXCEPTION 'payment mode required'
      USING ERRCODE = '22023',
            DETAIL = 'payment_mode_required';
  END IF;
  RETURN 'online';
END;
$$;

COMMENT ON FUNCTION public.campy_resolve_booking_payment_mode(text, text) IS
  'Resolve online | pay_at_park from the park payment mode (#231). both requires the guest choice.';

REVOKE ALL ON FUNCTION public.campy_resolve_booking_payment_mode(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.campy_resolve_booking_payment_mode(text, text)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.campy_booking_payment_amounts(
  p_plan_code text,
  p_currency text,
  p_total numeric,
  p_payment_mode text,
  OUT commission_amount numeric,
  OUT deposit_amount numeric,
  OUT amount_due_at_park numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  commission_amount := public.campy_plan_commission(p_plan_code, p_currency, p_total);
  IF p_payment_mode = 'pay_at_park' THEN
    deposit_amount := commission_amount;
    amount_due_at_park := round(greatest(p_total - deposit_amount, 0), 2);
  ELSE
    deposit_amount := 0;
    amount_due_at_park := 0;
  END IF;
END;
$$;

COMMENT ON FUNCTION public.campy_booking_payment_amounts(text, text, numeric, text) IS
  'Commission, online deposit, and amount due at the park for one stay (#231).';

REVOKE ALL ON FUNCTION public.campy_booking_payment_amounts(text, text, numeric, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.campy_booking_payment_amounts(text, text, numeric, text)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_campground_booking_terms(p_campground_id uuid)
RETURNS TABLE (
  payment_mode text,
  plan_code text,
  currency text,
  commission_percent numeric,
  minimum_fee numeric,
  country text,
  grace_hours integer,
  min_days_before_stay integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_currency text;
  v_country text;
BEGIN
  IF p_campground_id IS NULL THEN
    RAISE EXCEPTION 'campground required'
      USING ERRCODE = '22023';
  END IF;

  SELECT
    c.payment_mode,
    c.plan_code,
    c.currency,
    public.normalize_listing_country(c.country)
  INTO payment_mode, plan_code, v_currency, v_country
  FROM public.campgrounds AS c
  WHERE c.id = p_campground_id
    AND c.active IS TRUE;

  IF payment_mode IS NULL THEN
    RAISE EXCEPTION 'campground not found'
      USING ERRCODE = 'P0002';
  END IF;

  currency := coalesce(public.normalize_listing_currency(v_currency), 'CAD');
  country := coalesce(v_country, 'CA');

  SELECT f.commission_percent, f.minimum_fee
    INTO commission_percent, minimum_fee
  FROM public.owner_plan_fees AS f
  WHERE f.plan_code = get_campground_booking_terms.plan_code
    AND f.currency = get_campground_booking_terms.currency;

  SELECT r.grace_hours, r.min_days_before_stay
    INTO grace_hours, min_days_before_stay
  FROM public.deposit_refund_rules AS r
  WHERE r.country = get_campground_booking_terms.country;

  grace_hours := coalesce(grace_hours, 0);
  min_days_before_stay := coalesce(min_days_before_stay, 0);
  RETURN NEXT;
END;
$$;

COMMENT ON FUNCTION public.get_campground_booking_terms(uuid) IS
  'Guest-safe pay-at-park terms for an active campground (#231): payment mode, plan commission, and country refund rule. Omits monthly fees.';

REVOKE ALL ON FUNCTION public.get_campground_booking_terms(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_campground_booking_terms(uuid)
  TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Freeze plan and payment mode unless platform admin
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.campgrounds_protect_platform_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_trusted boolean := public._campy_is_trusted_profile_writer();
  v_platform boolean := public.is_platform_admin();
  v_cover text;
  v_photo text;
  v_gallery_re text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT (v_trusted OR v_platform)
      AND NEW.photos IS NOT NULL
      AND cardinality(NEW.photos) > 0
    THEN
      RAISE EXCEPTION 'campgrounds photos must be empty on insert'
        USING ERRCODE = '23514',
          DETAIL = 'photos_invalid';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP <> 'UPDATE' THEN
    RETURN NEW;
  END IF;

  IF NOT (v_trusted OR v_platform) THEN
    IF NEW.owner_id IS DISTINCT FROM OLD.owner_id
      OR NEW.commission_type_id IS DISTINCT FROM OLD.commission_type_id
      OR NEW.commission_value IS DISTINCT FROM OLD.commission_value
      OR NEW.active IS DISTINCT FROM OLD.active
      OR NEW.created_at IS DISTINCT FROM OLD.created_at
      OR NEW.plan_code IS DISTINCT FROM OLD.plan_code
      OR NEW.payment_mode IS DISTINCT FROM OLD.payment_mode
    THEN
      RAISE EXCEPTION 'platform_admin required for owner_id/commission/active/created_at'
        USING ERRCODE = '42501',
          DETAIL = 'platform_fields_locked';
    END IF;

    IF NEW.website IS DISTINCT FROM OLD.website
      AND NEW.website IS NOT NULL
      AND btrim(NEW.website) <> ''
      AND NEW.website !~* '^https?://'
    THEN
      RAISE EXCEPTION 'campgrounds website must be http(s) or empty'
        USING ERRCODE = '23514',
          DETAIL = 'website_invalid';
    END IF;

    IF NEW.cover_photo IS DISTINCT FROM OLD.cover_photo
      AND NEW.cover_photo IS NOT NULL
      AND btrim(NEW.cover_photo) <> ''
    THEN
      v_cover := btrim(NEW.cover_photo);
      IF v_cover ~ '\.\.'
        OR v_cover !~ (
          '^https?://[^/?#]+/storage/v1/object/public/park-media/'
          || NEW.id::text
          || '/cover/[^/?#]+$'
        )
      THEN
        RAISE EXCEPTION 'campgrounds cover_photo must be park-media cover for this park'
          USING ERRCODE = '23514',
            DETAIL = 'cover_photo_invalid';
      END IF;
    END IF;

    IF NEW.photos IS DISTINCT FROM OLD.photos THEN
      v_gallery_re :=
        '^https?://[^/?#]+/storage/v1/object/public/park-media/'
        || NEW.id::text
        || '/gallery/[^/?#%[:space:]]+$';
      FOREACH v_photo IN ARRAY coalesce(NEW.photos, '{}'::text[])
      LOOP
        IF v_photo IS NULL OR btrim(v_photo) = '' THEN
          RAISE EXCEPTION 'campgrounds photos must be park-media gallery for this park'
            USING ERRCODE = '23514',
              DETAIL = 'photos_invalid';
        END IF;
        IF v_photo = ANY (coalesce(OLD.photos, '{}'::text[])) THEN
          CONTINUE;
        END IF;
        v_photo := btrim(v_photo);
        IF v_photo ~ '\.\.'
          OR v_photo ~* '%2e|%2f|%5c'
          OR v_photo !~ v_gallery_re
        THEN
          RAISE EXCEPTION 'campgrounds photos must be park-media gallery for this park'
            USING ERRCODE = '23514',
              DETAIL = 'photos_invalid';
        END IF;
      END LOOP;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.campgrounds_protect_platform_fields() IS
  'BEFORE INSERT/UPDATE: non–platform_admin cannot change owner_id, commission, '
  'active, created_at, plan_code, or payment_mode (#231); validates website + park-media.';

-- ---------------------------------------------------------------------------
-- Admin views
-- ---------------------------------------------------------------------------

CREATE OR REPLACE VIEW public.v_campgrounds
WITH (security_invoker = true) AS
SELECT
  id,
  name,
  description,
  address,
  city,
  province,
  country,
  website,
  phone,
  st_y(location::geometry) AS latitude,
  st_x(location::geometry) AS longitude,
  currency,
  cover_photo,
  postal_code,
  payment_mode,
  plan_code
FROM public.campgrounds
WHERE active = true;

COMMENT ON VIEW public.v_campgrounds IS
  'Guest-facing active campgrounds (no commission fields; security_invoker). '
  'Includes payment_mode and plan_code for checkout (#231).';

REVOKE ALL ON TABLE public.v_campgrounds FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.v_campgrounds TO anon, authenticated;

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
  c.payment_mode
FROM public.campgrounds AS c
LEFT JOIN public.profiles AS p ON c.owner_id = p.id
LEFT JOIN public.commission_types AS ct ON ct.id = c.commission_type_id;

COMMENT ON VIEW public.v_campgrounds_admin IS
  'Admin catalog of all campgrounds + owner identity + commission + plan and payment mode (#231).';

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
  'Park catalog for park ops. platform_admin: all + commission. Plan and payment mode stay visible to park ops (#231).';

REVOKE ALL ON FUNCTION public.get_campgrounds_admin(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_campgrounds_admin(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_campgrounds_admin(uuid) TO authenticated;

COMMIT;

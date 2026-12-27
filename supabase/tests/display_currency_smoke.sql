-- Display currency FX cache, conversion fallback, cross-currency search,
-- and preferred_currency persistence / RLS (#241).
--
-- Run via: npm run test:sql-smoke
-- Do not run against the shared/live Supabase project.

BEGIN;

DO $smoke$
DECLARE
  v_owner uuid := 'a2410000-0000-4000-8000-000000000001';
  v_guest uuid := 'a2410000-0000-4000-8000-000000000002';
  v_other uuid := 'a2410000-0000-4000-8000-000000000003';
  v_park_cad uuid := 'a2410000-0000-4000-8000-000000000010';
  v_park_usd uuid := 'a2410000-0000-4000-8000-000000000011';
  v_park_mxn uuid := 'a2410000-0000-4000-8000-000000000012';
  v_site_cad uuid := 'a2410000-0000-4000-8000-000000000021';
  v_site_usd uuid := 'a2410000-0000-4000-8000-000000000022';
  v_site_mxn uuid := 'a2410000-0000-4000-8000-000000000023';
  v_owner_role_id integer;
  v_user_role_id integer;
  v_site_type integer;
  v_commission_type integer;
  v_rate numeric;
  v_converted numeric;
  v_ids uuid[];
  v_pref text;
  v_n integer;
  guest_jwt text := json_build_object(
    'sub', 'a2410000-0000-4000-8000-000000000002',
    'role', 'authenticated'
  )::text;
  other_jwt text := json_build_object(
    'sub', 'a2410000-0000-4000-8000-000000000003',
    'role', 'authenticated'
  )::text;
  anon_jwt text := json_build_object('role', 'anon')::text;
BEGIN
  IF to_regclass('public.currency_exchange_rates') IS NULL THEN
    RAISE EXCEPTION 'currency_exchange_rates table missing';
  END IF;

  SELECT count(*) INTO v_n FROM public.currency_exchange_rates;
  IF v_n < 9 THEN
    RAISE EXCEPTION 'expected seeded FX pairs, got %', v_n;
  END IF;

  v_rate := public.currency_exchange_rate('USD', 'CAD');
  IF v_rate IS NULL OR v_rate <= 0 THEN
    RAISE EXCEPTION 'USD→CAD rate missing';
  END IF;

  v_converted := public.convert_currency_amount(100, 'USD', 'CAD');
  IF v_converted IS DISTINCT FROM (100 * v_rate) THEN
    RAISE EXCEPTION 'convert 100 USD→CAD want %, got %', 100 * v_rate, v_converted;
  END IF;

  IF public.convert_currency_amount(40, 'CAD', 'CAD') IS DISTINCT FROM 40 THEN
    RAISE EXCEPTION 'same-currency convert must keep the amount';
  END IF;

  -- Fallback: delete a cached pair and confirm the seed helper still converts.
  DELETE FROM public.currency_exchange_rates
  WHERE base_currency = 'USD' AND quote_currency = 'CAD';
  v_rate := public.currency_exchange_rate('USD', 'CAD');
  IF v_rate IS DISTINCT FROM public.seed_currency_exchange_rate('USD', 'CAD') THEN
    RAISE EXCEPTION 'missing cache row must fall back to seed, got %', v_rate;
  END IF;
  INSERT INTO public.currency_exchange_rates (
    base_currency, quote_currency, rate, rate_date, source
  ) VALUES (
    'USD', 'CAD', 1.4364, DATE '2026-12-24', 'seed'
  );

  SELECT id INTO v_owner_role_id FROM public.user_roles WHERE code = 'owner';
  SELECT id INTO v_user_role_id FROM public.user_roles WHERE code = 'user';
  SELECT id INTO v_site_type FROM public.site_types WHERE code = 'RV' LIMIT 1;
  SELECT id INTO v_commission_type FROM public.commission_types LIMIT 1;
  IF v_owner_role_id IS NULL OR v_user_role_id IS NULL OR v_site_type IS NULL
     OR v_commission_type IS NULL THEN
    RAISE EXCEPTION 'fixture lookups missing';
  END IF;

  INSERT INTO auth.users (id, email) VALUES
    (v_owner, 'owner-241@example.test'),
    (v_guest, 'guest-241@example.test'),
    (v_other, 'other-241@example.test')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email) VALUES
    (v_owner, v_owner_role_id, 'FX Owner', 'owner-241@example.test'),
    (v_guest, v_user_role_id, 'FX Guest', 'guest-241@example.test'),
    (v_other, v_user_role_id, 'FX Other', 'other-241@example.test')
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        deleted_at = NULL;

  INSERT INTO public.campgrounds (
    id, owner_id, name, city, province, country, location, active,
    currency, commission_type_id, commission_value
  ) VALUES
    (
      v_park_cad, v_owner, 'Zqx241CadCamp', 'Banff', 'AB', 'CA',
      public.ST_SetSRID(public.ST_MakePoint(-115.57, 51.18), 4326)::public.geography,
      true, 'CAD', v_commission_type, 10
    ),
    (
      v_park_usd, v_owner, 'Zqx241UsdCamp', 'Seattle', 'WA', 'US',
      public.ST_SetSRID(public.ST_MakePoint(-122.33, 47.61), 4326)::public.geography,
      true, 'USD', v_commission_type, 10
    ),
    (
      v_park_mxn, v_owner, 'Zqx241MxnCamp', 'Todos Santos', 'BCS', 'MX',
      public.ST_SetSRID(public.ST_MakePoint(-110.22, 23.45), 4326)::public.geography,
      true, 'MXN', v_commission_type, 10
    );

  INSERT INTO public.sites (
    id, campground_id, name, site_type_id, price_per_night_base,
    pricing_rules, max_guests, driveway_type, max_rig_length
  ) VALUES
    (v_site_cad, v_park_cad, 'CAD site', v_site_type, 50, '{}'::jsonb, 4, 'BACK_IN', 40),
    (v_site_usd, v_park_usd, 'USD site', v_site_type, 40, '{}'::jsonb, 4, 'BACK_IN', 40),
    (v_site_mxn, v_park_mxn, 'MXN site', v_site_type, 1800, '{}'::jsonb, 4, 'BACK_IN', 40);

  -- CAD 50, USD 40 (~57.46 CAD), MXN 1800 (~129.69 CAD). Max 60 CAD keeps CAD+USD.
  SELECT array_agg(id ORDER BY id)
  INTO v_ids
  FROM public.search_campgrounds(
    q := 'Zqx241',
    max_price := 60,
    filter_currency := 'CAD',
    sort_key := 'price'
  ) AS s
  WHERE s.id IN (v_park_cad, v_park_usd, v_park_mxn);
  IF v_ids IS DISTINCT FROM ARRAY[v_park_cad, v_park_usd] THEN
    RAISE EXCEPTION 'CAD max 60 should keep CAD+USD parks, got %', v_ids;
  END IF;

  -- ARRAY(SELECT ...) keeps the RPC price-sort order.
  v_ids := ARRAY(
    SELECT s.id
    FROM public.search_campgrounds(
      q := 'Zqx241',
      filter_currency := 'CAD',
      sort_key := 'price'
    ) AS s
    WHERE s.id IN (v_park_cad, v_park_usd, v_park_mxn)
  );
  IF v_ids IS DISTINCT FROM ARRAY[v_park_cad, v_park_usd, v_park_mxn] THEN
    RAISE EXCEPTION 'CAD price sort should be CAD, USD, MXN got %', v_ids;
  END IF;

  -- Returned card amounts stay in listing currency.
  IF EXISTS (
    SELECT 1
    FROM public.search_campgrounds(q := 'Zqx241', filter_currency := 'USD') AS s
    WHERE (s.id = v_park_mxn AND (s.min_price_per_night IS DISTINCT FROM 1800
      OR s.price_currency IS DISTINCT FROM 'MXN'))
  ) THEN
    RAISE EXCEPTION 'search must return listing-currency amounts';
  END IF;

  -- preferred_currency persistence + RLS
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', guest_jwt, true);

  UPDATE public.profiles
  SET preferred_currency = 'MXN'
  WHERE id = v_guest;
  SELECT preferred_currency INTO v_pref FROM public.profiles WHERE id = v_guest;
  IF v_pref IS DISTINCT FROM 'MXN' THEN
    RAISE EXCEPTION 'guest should update own preferred_currency, got %', v_pref;
  END IF;

  UPDATE public.profiles
  SET preferred_currency = 'USD'
  WHERE id = v_other;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'guest must not update another profile currency';
  END IF;

  BEGIN
    UPDATE public.profiles
    SET preferred_currency = 'EUR'
    WHERE id = v_guest;
    RAISE EXCEPTION 'EUR preferred_currency should fail the check';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
  END;

  RESET ROLE;
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', anon_jwt, true);
  BEGIN
    UPDATE public.profiles SET preferred_currency = 'USD' WHERE id = v_guest;
    RAISE EXCEPTION 'anon must not update preferred_currency';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;
  RESET ROLE;

  RAISE NOTICE 'display currency smoke passed';
END;
$smoke$;

ROLLBACK;

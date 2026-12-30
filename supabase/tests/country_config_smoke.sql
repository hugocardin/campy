-- Country config SQL smoke (issue 194 slice 1).
--
-- Checks normalize_listing_country / region / postal helpers and the
-- campgrounds write trigger. Seeds rows inside one transaction, then ROLLBACK.
--
-- Run via: npm run test:sql-smoke
-- Do not run against the shared/live Supabase project.

BEGIN;

DO $smoke$
DECLARE
  v_owner uuid := 'a1940001-0000-4000-8000-000000000001';
  v_park uuid := 'a1940001-0000-4000-8000-000000000010';
  v_owner_role_id integer;
  v_country text;
  v_region text;
  v_detail text;
BEGIN
  SELECT id INTO v_owner_role_id FROM public.user_roles WHERE code = 'owner';
  IF v_owner_role_id IS NULL THEN
    RAISE EXCEPTION 'owner role missing';
  END IF;

  INSERT INTO auth.users (id, email)
  VALUES (v_owner, 'country-config-smoke-owner@example.com')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, role_id, full_name, email)
  VALUES (
    v_owner,
    v_owner_role_id,
    'Country Config Smoke Owner',
    'country-config-smoke-owner@example.com'
  )
  ON CONFLICT (id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        deleted_at = NULL;

  IF public.normalize_listing_country('Canada') IS DISTINCT FROM 'CA' THEN
    RAISE EXCEPTION 'Canada should normalize to CA';
  END IF;
  IF public.normalize_listing_country('United States') IS DISTINCT FROM 'US' THEN
    RAISE EXCEPTION 'United States should normalize to US';
  END IF;
  IF public.normalize_listing_country('México') IS DISTINCT FROM 'MX' THEN
    RAISE EXCEPTION 'México should normalize to MX';
  END IF;
  IF public.normalize_listing_country('FR') IS NOT NULL THEN
    RAISE EXCEPTION 'unknown country should be NULL';
  END IF;

  IF public.normalize_listing_region('CA', 'Québec') IS DISTINCT FROM 'QC' THEN
    RAISE EXCEPTION 'Québec should normalize to QC';
  END IF;
  IF public.normalize_listing_region('US', 'California') IS DISTINCT FROM 'CA' THEN
    RAISE EXCEPTION 'California should normalize to US CA';
  END IF;
  IF public.normalize_listing_region('MX', 'Jalisco') IS DISTINCT FROM 'JAL' THEN
    RAISE EXCEPTION 'Jalisco should normalize to JAL';
  END IF;
  IF public.normalize_listing_region('MX', 'México') IS DISTINCT FROM 'MEX' THEN
    RAISE EXCEPTION 'México as a region should normalize to MEX';
  END IF;
  IF public.normalize_listing_region('MX', 'Mexico') IS DISTINCT FROM 'MEX' THEN
    RAISE EXCEPTION 'Mexico as a region should normalize to MEX';
  END IF;
  IF public.normalize_listing_region('MX', 'Ciudad de México') IS DISTINCT FROM 'CMX' THEN
    RAISE EXCEPTION 'Ciudad de México should normalize to CMX';
  END IF;
  IF public.normalize_listing_region('MX', 'Ville de Mexico') IS DISTINCT FROM 'CMX' THEN
    RAISE EXCEPTION 'Ville de Mexico should normalize to CMX';
  END IF;
  IF public.normalize_listing_region('CA', 'Texas') IS NOT NULL THEN
    RAISE EXCEPTION 'Texas is not a CA region';
  END IF;

  -- is_valid_listing_postal was a wrapper around normalize_listing_postal IS NOT NULL.
  IF public.normalize_listing_postal('CA', 'v6b1a1') IS NULL THEN
    RAISE EXCEPTION 'CA postal v6b1a1 should be valid';
  END IF;
  IF public.normalize_listing_postal('US', '98101-1234') IS NULL THEN
    RAISE EXCEPTION 'US ZIP+4 should be valid';
  END IF;
  IF public.normalize_listing_postal('MX', '06000') IS NULL THEN
    RAISE EXCEPTION 'MX postal 06000 should be valid';
  END IF;
  IF public.normalize_listing_postal('CA', '98101') IS NOT NULL THEN
    RAISE EXCEPTION 'US ZIP must not validate as CA postal';
  END IF;
  IF public.normalize_listing_postal('CA', 'V6B1A1') IS DISTINCT FROM 'V6B 1A1' THEN
    RAISE EXCEPTION 'CA postal should canonicalize with a space';
  END IF;
  IF public.normalize_listing_postal('CA', 'D6B 1A1') IS NOT NULL THEN
    RAISE EXCEPTION 'invalid CA postal D6B 1A1 should be NULL';
  END IF;
  IF public.normalize_listing_postal('CA', 'V6B---1A1!!!') IS NOT NULL THEN
    RAISE EXCEPTION 'CA postal with extra punctuation should be NULL';
  END IF;
  IF public.normalize_listing_postal('US', 'abc98101xyz') IS NOT NULL THEN
    RAISE EXCEPTION 'US ZIP with embedded letters should be NULL';
  END IF;
  IF public.normalize_listing_postal('US', '98-101') IS NOT NULL THEN
    RAISE EXCEPTION 'US ZIP with misplaced hyphen should be NULL';
  END IF;
  IF public.normalize_listing_postal('MX', 'foo06000bar') IS NOT NULL THEN
    RAISE EXCEPTION 'MX postal with embedded letters should be NULL';
  END IF;

  INSERT INTO public.campgrounds (
    id, owner_id, name, city, province, country, location, active,
    currency, commission_type_id, commission_value
  ) VALUES (
    v_park, v_owner, 'Country Config Smoke Park', 'Montréal', 'Québec', 'Canada',
    public.ST_SetSRID(public.ST_MakePoint(-73.57, 45.50), 4326)::public.geography,
    false, 'CAD', 1, 0
  );

  SELECT country, province INTO v_country, v_region
  FROM public.campgrounds WHERE id = v_park;
  IF v_country IS DISTINCT FROM 'CA' OR v_region IS DISTINCT FROM 'QC' THEN
    RAISE EXCEPTION 'insert should store CA / QC, got % / %', v_country, v_region;
  END IF;

  BEGIN
    UPDATE public.campgrounds
    SET country = 'FR'
    WHERE id = v_park;
    RAISE EXCEPTION 'invalid country should fail';
  EXCEPTION
    WHEN check_violation THEN
      GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
      IF v_detail IS DISTINCT FROM 'country_invalid' THEN
        RAISE EXCEPTION 'expected country_invalid, got %', v_detail;
      END IF;
  END;

  BEGIN
    UPDATE public.campgrounds
    SET province = 'Texas'
    WHERE id = v_park;
    RAISE EXCEPTION 'Texas should be invalid for CA';
  EXCEPTION
    WHEN check_violation THEN
      GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
      IF v_detail IS DISTINCT FROM 'region_invalid' THEN
        RAISE EXCEPTION 'expected region_invalid, got %', v_detail;
      END IF;
  END;

  UPDATE public.campgrounds
  SET province = '   '
  WHERE id = v_park;

  SELECT province INTO v_region
  FROM public.campgrounds WHERE id = v_park;
  IF v_region IS NOT NULL THEN
    RAISE EXCEPTION 'whitespace-only province should become NULL, got %', v_region;
  END IF;

  UPDATE public.campgrounds
  SET country = 'US', province = 'Washington', currency = 'USD'
  WHERE id = v_park;

  SELECT country, province INTO v_country, v_region
  FROM public.campgrounds WHERE id = v_park;
  IF v_country IS DISTINCT FROM 'US' OR v_region IS DISTINCT FROM 'WA' THEN
    RAISE EXCEPTION 'US update should store US / WA, got % / %', v_country, v_region;
  END IF;
END;
$smoke$;

ROLLBACK;

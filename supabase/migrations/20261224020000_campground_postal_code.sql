-- Issue 194 slice 2: persist listing postal / ZIP on campgrounds.
-- Leave issue 194 open. Do not apply this migration to the shared Supabase
-- project from the agent. Apply after merge.

BEGIN;

ALTER TABLE public.campgrounds
  ADD COLUMN IF NOT EXISTS postal_code text;

COMMENT ON COLUMN public.campgrounds.postal_code IS
  'Canonical listing postal / ZIP (#194). CA A1A 1A1, US ##### or #####-####, '
  'MX #####. NULL when unset. Normalized by campgrounds_normalize_listing_location.';

ALTER TABLE public.campgrounds
  DROP CONSTRAINT IF EXISTS campgrounds_postal_code_check;

ALTER TABLE public.campgrounds
  ADD CONSTRAINT campgrounds_postal_code_check
  CHECK (
    postal_code IS NULL
    OR public.normalize_listing_postal(country, postal_code)
      IS NOT DISTINCT FROM postal_code
  );

COMMENT ON CONSTRAINT campgrounds_postal_code_check ON public.campgrounds IS
  'postal_code is NULL or already canonical for the listing country.';

-- Guest view is security_invoker, so anon/authenticated need the column.
GRANT SELECT (postal_code) ON TABLE public.campgrounds TO anon, authenticated;
GRANT INSERT (postal_code), UPDATE (postal_code)
  ON TABLE public.campgrounds TO authenticated;

CREATE OR REPLACE FUNCTION public.campgrounds_normalize_listing_location()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_country text;
  v_region text;
  v_postal text;
BEGIN
  IF NEW.country IS NULL OR btrim(NEW.country) = '' THEN
    v_country := 'CA';
  ELSE
    v_country := public.normalize_listing_country(NEW.country);
  END IF;

  IF v_country IS NULL THEN
    RAISE EXCEPTION 'campgrounds country must be CA, US, or MX'
      USING ERRCODE = '23514',
        DETAIL = 'country_invalid';
  END IF;
  NEW.country := v_country;

  IF NEW.province IS NULL OR btrim(NEW.province) = '' THEN
    NEW.province := NULL;
  ELSE
    v_region := public.normalize_listing_region(NEW.country, NEW.province);
    IF v_region IS NULL THEN
      RAISE EXCEPTION 'campgrounds province must match the listing country'
        USING ERRCODE = '23514',
          DETAIL = 'region_invalid';
    END IF;
    NEW.province := v_region;
  END IF;

  IF NEW.postal_code IS NULL OR btrim(NEW.postal_code) = '' THEN
    NEW.postal_code := NULL;
  ELSE
    v_postal := public.normalize_listing_postal(NEW.country, NEW.postal_code);
    IF v_postal IS NULL THEN
      RAISE EXCEPTION 'campgrounds postal_code must match the listing country'
        USING ERRCODE = '23514',
          DETAIL = 'postal_invalid';
    END IF;
    NEW.postal_code := v_postal;
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.campgrounds_normalize_listing_location() IS
  'BEFORE INSERT/UPDATE: store canonical country CA/US/MX, subdivision codes, '
  'and postal/ZIP (#194). Blank country defaults to CA. Unknown country, '
  'region, or postal fails.';

REVOKE ALL ON FUNCTION public.campgrounds_normalize_listing_location() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_campgrounds_normalize_listing_location
  ON public.campgrounds;
CREATE TRIGGER trg_campgrounds_normalize_listing_location
  BEFORE INSERT OR UPDATE OF country, province, postal_code ON public.campgrounds
  FOR EACH ROW
  EXECUTE FUNCTION public.campgrounds_normalize_listing_location();

-- Append postal_code so existing view column order stays stable.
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
  postal_code
FROM public.campgrounds
WHERE active = true;

COMMENT ON VIEW public.v_campgrounds IS
  'Guest-facing active campgrounds (no commission fields; security_invoker).';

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
  c.postal_code
FROM public.campgrounds AS c
LEFT JOIN public.profiles AS p ON c.owner_id = p.id
LEFT JOIN public.commission_types AS ct ON ct.id = c.commission_type_id;

COMMENT ON VIEW public.v_campgrounds_admin IS
  'Admin catalog of all campgrounds + owner identity + commission type name '
  '+ gallery photos + postal code (direct SELECT revoked).';

REVOKE ALL ON TABLE public.v_campgrounds_admin FROM PUBLIC, anon, authenticated;

-- RETURNS SETOF view: recreate so the composite row includes postal_code.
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
  'Park catalog for park ops (E1 / #140). platform_admin: all + commission. '
  'admin: all, commission nulled by field name. owner role: owned parks, '
  'commission nulled. Direct view SELECT revoked.';

REVOKE ALL ON FUNCTION public.get_campgrounds_admin(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_campgrounds_admin(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_campgrounds_admin(uuid) TO authenticated;

COMMIT;

-- Issue 199 slice 2: per-park IANA timezone (#143 / #199).
-- Leave issue 199 open. Apply after merge. Do not apply to shared Supabase
-- from the agent. Latest main migrations are 20261224030000 and 20261224040000.

BEGIN;

ALTER TABLE public.campgrounds
  ADD COLUMN IF NOT EXISTS timezone text;

UPDATE public.campgrounds
SET timezone = 'America/Toronto'
WHERE timezone IS NULL OR btrim(timezone) = '';

ALTER TABLE public.campgrounds
  ALTER COLUMN timezone SET DEFAULT 'America/Toronto';

ALTER TABLE public.campgrounds
  ALTER COLUMN timezone SET NOT NULL;

COMMENT ON COLUMN public.campgrounds.timezone IS
  'IANA timezone for park calendar days (#143 / #199). Existing rows default '
  'to America/Toronto. Occupancy, park bookings, and overview use this zone.';

-- Postgres accepts a zone when AT TIME ZONE succeeds. STABLE: tzdata can change.
CREATE OR REPLACE FUNCTION public.is_iana_timezone(tz text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
BEGIN
  IF tz IS NULL OR btrim(tz) = '' OR tz IS DISTINCT FROM btrim(tz) THEN
    RETURN false;
  END IF;
  BEGIN
    PERFORM pg_catalog.now() AT TIME ZONE tz;
    RETURN true;
  EXCEPTION
    WHEN invalid_parameter_value THEN
      RETURN false;
  END;
END;
$$;

COMMENT ON FUNCTION public.is_iana_timezone(text) IS
  'True when tz is a non-empty trimmed timezone name accepted by AT TIME ZONE.';

REVOKE ALL ON FUNCTION public.is_iana_timezone(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_iana_timezone(text) TO authenticated;

ALTER TABLE public.campgrounds
  DROP CONSTRAINT IF EXISTS campgrounds_timezone_chk;

ALTER TABLE public.campgrounds
  ADD CONSTRAINT campgrounds_timezone_chk
  CHECK (public.is_iana_timezone(timezone));

COMMENT ON CONSTRAINT campgrounds_timezone_chk ON public.campgrounds IS
  'timezone must be a name accepted by AT TIME ZONE.';

-- Park-ops table reads are column-granted. Occupancy uses get_campgrounds_admin.
GRANT SELECT (timezone) ON TABLE public.campgrounds TO authenticated;

-- Append timezone so existing admin view column order stays stable.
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
  c.timezone
FROM public.campgrounds AS c
LEFT JOIN public.profiles AS p ON c.owner_id = p.id
LEFT JOIN public.commission_types AS ct ON ct.id = c.commission_type_id;

COMMENT ON VIEW public.v_campgrounds_admin IS
  'Admin catalog of all campgrounds + owner identity + commission type name '
  '+ gallery photos + postal code + timezone (direct SELECT revoked).';

REVOKE ALL ON TABLE public.v_campgrounds_admin FROM PUBLIC, anon, authenticated;

-- RETURNS SETOF view: recreate so the composite row includes timezone.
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

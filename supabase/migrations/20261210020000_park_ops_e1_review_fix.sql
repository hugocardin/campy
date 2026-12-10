-- E1 / #140 review follow-up (Hugo product rules + cardin threads).
-- Idempotent — do not edit 20261210010000 (already applied live).
--
-- 1) can_manage_campground: live profile + role owner (align list RPC)
-- 2) Freeze owner_id / commission / active / created_at unless platform_admin
--    OR trusted writer (_campy_is_trusted_profile_writer)
-- 3) Validate website + cover_photo on non-platform updates
-- 4) Freeze sites.campground_id reassignment
-- 5) get_campgrounds_admin: commission only for platform_admin; named-field mask
-- 6) Probe notes live in supabase/probes/park-ops-e1.md

BEGIN;

-- ---------------------------------------------------------------------------
-- 1) Live park-owner helper + tighten can_manage_campground
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_live_park_owner(p_campground_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    p_campground_id IS NOT NULL
    AND (SELECT auth.uid()) IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.profiles AS p
      INNER JOIN public.user_roles AS r ON r.id = p.role_id
      INNER JOIN public.campgrounds AS c ON c.id = p_campground_id
      WHERE p.id = (SELECT auth.uid())
        AND p.deleted_at IS NULL
        AND r.code = 'owner'
        AND c.owner_id = p.id
    );
$$;

REVOKE ALL ON FUNCTION public.is_live_park_owner(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_live_park_owner(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.is_live_park_owner(uuid) TO authenticated;

COMMENT ON FUNCTION public.is_live_park_owner(uuid) IS
  'True when auth.uid() is campgrounds.owner_id AND live profiles.role = owner (E1).';

CREATE OR REPLACE FUNCTION public.can_manage_campground(p_campground_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    p_campground_id IS NOT NULL
    AND (SELECT auth.uid()) IS NOT NULL
    AND (
      public.is_support_admin()
      OR public.is_live_park_owner(p_campground_id)
    );
$$;

COMMENT ON FUNCTION public.can_manage_campground(uuid) IS
  'Park ops (E1): support admin (admin|platform_admin, any park) OR live '
  'role=owner with campgrounds.owner_id = auth.uid(). Demoted/soft-deleted '
  'profiles lose park writes even if still owner_id.';

-- Inactive SELECT: owned inactive only when live owner (not demoted guest).
DROP POLICY IF EXISTS campgrounds_select_active_or_park_ops
  ON public.campgrounds;

CREATE POLICY campgrounds_select_active_or_park_ops
  ON public.campgrounds
  FOR SELECT TO authenticated
  USING (
    active
    OR (SELECT public.is_support_admin())
    OR (SELECT public.is_live_park_owner(id))
  );

DROP POLICY IF EXISTS sites_select_active_park_or_park_ops ON public.sites;

CREATE POLICY sites_select_active_park_or_park_ops
  ON public.sites
  FOR SELECT TO authenticated
  USING (
    (SELECT public.is_support_admin())
    OR EXISTS (
      SELECT 1
      FROM public.campgrounds AS c
      WHERE c.id = sites.campground_id
        AND (
          c.active
          OR (SELECT public.is_live_park_owner(c.id))
        )
    )
  );

-- ---------------------------------------------------------------------------
-- 2–3) Platform-field freeze + website/cover validation for park-ops writers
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
  v_prefix text;
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RETURN NEW;
  END IF;

  -- Trusted writers (service_role / SQL editor) and platform_admin may change
  -- owner_id, commission, active, created_at.
  IF NOT (v_trusted OR v_platform) THEN
    IF NEW.owner_id IS DISTINCT FROM OLD.owner_id
      OR NEW.commission_type_id IS DISTINCT FROM OLD.commission_type_id
      OR NEW.commission_value IS DISTINCT FROM OLD.commission_value
      OR NEW.active IS DISTINCT FROM OLD.active
      OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'platform_admin required for owner_id/commission/active/created_at'
        USING ERRCODE = '42501',
          DETAIL = 'platform_fields_locked';
    END IF;

    -- website: empty/null OK; otherwise must look like http(s) URL (app also validates).
    IF NEW.website IS DISTINCT FROM OLD.website
      AND NEW.website IS NOT NULL
      AND btrim(NEW.website) <> ''
      AND NEW.website !~* '^https?://'
    THEN
      RAISE EXCEPTION 'campgrounds website must be http(s) or empty'
        USING ERRCODE = '23514',
          DETAIL = 'website_invalid';
    END IF;

    -- cover_photo: null OK; otherwise must be this park's park-media cover prefix.
    IF NEW.cover_photo IS DISTINCT FROM OLD.cover_photo
      AND NEW.cover_photo IS NOT NULL
      AND btrim(NEW.cover_photo) <> ''
    THEN
      v_cover := btrim(NEW.cover_photo);
      v_prefix := NEW.id::text || '/cover/';
      IF position(v_prefix IN v_cover) = 0 THEN
        RAISE EXCEPTION 'campgrounds cover_photo must be park-media cover for this park'
          USING ERRCODE = '23514',
            DETAIL = 'cover_photo_invalid';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.campgrounds_protect_platform_fields() IS
  'BEFORE UPDATE: non–platform_admin (and non-trusted) cannot change owner_id, '
  'commission, active, created_at; validates website/cover_photo (E1 / #140). '
  'Trusted = _campy_is_trusted_profile_writer (service_role / SQL editor).';

DROP TRIGGER IF EXISTS trg_campgrounds_protect_platform_fields
  ON public.campgrounds;
CREATE TRIGGER trg_campgrounds_protect_platform_fields
  BEFORE UPDATE ON public.campgrounds
  FOR EACH ROW
  EXECUTE FUNCTION public.campgrounds_protect_platform_fields();

-- ---------------------------------------------------------------------------
-- 4) Freeze sites.campground_id (everyone except trusted writer)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sites_protect_campground_id()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
    AND NEW.campground_id IS DISTINCT FROM OLD.campground_id
    AND NOT public._campy_is_trusted_profile_writer()
  THEN
    RAISE EXCEPTION 'sites.campground_id is immutable'
      USING ERRCODE = '23514',
        DETAIL = 'campground_id_locked';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sites_protect_campground_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sites_protect_campground_id()
  FROM anon, authenticated;

COMMENT ON FUNCTION public.sites_protect_campground_id() IS
  'BEFORE UPDATE: reject campground_id moves except trusted writers (E1 / #140).';

DROP TRIGGER IF EXISTS trg_sites_protect_campground_id ON public.sites;
CREATE TRIGGER trg_sites_protect_campground_id
  BEFORE UPDATE OF campground_id ON public.sites
  FOR EACH ROW
  EXECUTE FUNCTION public.sites_protect_campground_id();

-- ---------------------------------------------------------------------------
-- 5) get_campgrounds_admin: commission only for platform_admin; field-name mask
-- ---------------------------------------------------------------------------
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
    -- platform_admin + admin: all parks. Commission only for platform_admin.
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

COMMIT;

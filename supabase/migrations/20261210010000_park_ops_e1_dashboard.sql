-- Phase E1: shared park-ops RLS for owner (scoped) + admin/platform_admin (any).
-- Idempotent follow-up — do not edit earlier catalog / availability migrations.
--
-- 1) can_manage_campground / can_manage_site / can_manage_park_media_object
-- 2) Campgrounds/sites SELECT (inactive owned or support) + park-ops UPDATE
-- 3) Junction + availability write policies for park ops
-- 4) Storage park-media writes for manageable parks
-- 5) get_campgrounds_admin scoped list + commission mask for owners
-- 6) Freeze owner_id / commission unless platform_admin
-- 7) Currency-lock probe gated on can_manage_campground

BEGIN;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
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
      OR public.is_campground_park_owner(p_campground_id)
    );
$$;

REVOKE ALL ON FUNCTION public.can_manage_campground(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.can_manage_campground(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.can_manage_campground(uuid) TO authenticated;

COMMENT ON FUNCTION public.can_manage_campground(uuid) IS
  'Park ops (E1): support admin (admin|platform_admin, any park) OR '
  'campgrounds.owner_id = auth.uid(). Mirrors can_moderate_campground_reviews scope.';

CREATE OR REPLACE FUNCTION public.can_manage_site(p_site_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    p_site_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.sites AS s
      WHERE s.id = p_site_id
        AND public.can_manage_campground(s.campground_id)
    );
$$;

REVOKE ALL ON FUNCTION public.can_manage_site(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.can_manage_site(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.can_manage_site(uuid) TO authenticated;

COMMENT ON FUNCTION public.can_manage_site(uuid) IS
  'True when caller can_manage_campground for the site''s campground (E1).';

CREATE OR REPLACE FUNCTION public.can_manage_park_media_object(p_object_name text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_prefix text;
BEGIN
  IF p_object_name IS NULL OR btrim(p_object_name) = '' THEN
    RETURN false;
  END IF;

  v_prefix := split_part(p_object_name, '/', 1);
  IF v_prefix !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN false;
  END IF;

  RETURN public.can_manage_campground(v_prefix::uuid);
END;
$$;

REVOKE ALL ON FUNCTION public.can_manage_park_media_object(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.can_manage_park_media_object(text) FROM anon;
GRANT EXECUTE ON FUNCTION public.can_manage_park_media_object(text) TO authenticated;

COMMENT ON FUNCTION public.can_manage_park_media_object(text) IS
  'Storage path `{campgroundId}/…` is manageable by park ops (E1).';

-- ---------------------------------------------------------------------------
-- Freeze owner_id / commission for non–platform_admin writers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.campgrounds_protect_platform_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NOT public.is_platform_admin() THEN
    IF NEW.owner_id IS DISTINCT FROM OLD.owner_id
      OR NEW.commission_type_id IS DISTINCT FROM OLD.commission_type_id
      OR NEW.commission_value IS DISTINCT FROM OLD.commission_value
    THEN
      RAISE EXCEPTION 'platform_admin required for owner_id/commission'
        USING ERRCODE = '42501',
          DETAIL = 'platform_fields_locked';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.campgrounds_protect_platform_fields() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.campgrounds_protect_platform_fields()
  FROM anon, authenticated;

COMMENT ON FUNCTION public.campgrounds_protect_platform_fields() IS
  'BEFORE UPDATE: non–platform_admin cannot change owner_id or commission (E1).';

DROP TRIGGER IF EXISTS trg_campgrounds_protect_platform_fields
  ON public.campgrounds;
CREATE TRIGGER trg_campgrounds_protect_platform_fields
  BEFORE UPDATE OF owner_id, commission_type_id, commission_value
  ON public.campgrounds
  FOR EACH ROW
  EXECUTE FUNCTION public.campgrounds_protect_platform_fields();

-- ---------------------------------------------------------------------------
-- campgrounds RLS
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS campgrounds_select_active_or_platform_admin
  ON public.campgrounds;
DROP POLICY IF EXISTS campgrounds_select_active_or_park_ops
  ON public.campgrounds;

CREATE POLICY campgrounds_select_active_or_park_ops
  ON public.campgrounds
  FOR SELECT TO authenticated
  USING (
    active
    OR (SELECT public.is_support_admin())
    OR owner_id = (SELECT auth.uid())
  );

DROP POLICY IF EXISTS campgrounds_update_platform_admin ON public.campgrounds;
DROP POLICY IF EXISTS campgrounds_update_park_ops ON public.campgrounds;

CREATE POLICY campgrounds_update_park_ops
  ON public.campgrounds
  FOR UPDATE TO authenticated
  USING ((SELECT public.can_manage_campground(id)))
  WITH CHECK ((SELECT public.can_manage_campground(id)));

-- INSERT / DELETE remain platform_admin-only (existing policies).

-- ---------------------------------------------------------------------------
-- sites RLS
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS sites_select_active_park_or_platform_admin ON public.sites;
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
        AND (c.active OR c.owner_id = (SELECT auth.uid()))
    )
  );

DROP POLICY IF EXISTS sites_insert_platform_admin ON public.sites;
DROP POLICY IF EXISTS sites_insert_park_ops ON public.sites;

CREATE POLICY sites_insert_park_ops
  ON public.sites
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.can_manage_campground(campground_id)));

DROP POLICY IF EXISTS sites_update_platform_admin ON public.sites;
DROP POLICY IF EXISTS sites_update_park_ops ON public.sites;

CREATE POLICY sites_update_park_ops
  ON public.sites
  FOR UPDATE TO authenticated
  USING ((SELECT public.can_manage_campground(campground_id)))
  WITH CHECK ((SELECT public.can_manage_campground(campground_id)));

DROP POLICY IF EXISTS sites_delete_platform_admin ON public.sites;
DROP POLICY IF EXISTS sites_delete_park_ops ON public.sites;

CREATE POLICY sites_delete_park_ops
  ON public.sites
  FOR DELETE TO authenticated
  USING ((SELECT public.can_manage_campground(campground_id)));

-- ---------------------------------------------------------------------------
-- campground_amenities / site_amenities park-ops writes
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS campground_amenities_insert_platform_admin
  ON public.campground_amenities;
DROP POLICY IF EXISTS campground_amenities_insert_park_ops
  ON public.campground_amenities;
CREATE POLICY campground_amenities_insert_park_ops
  ON public.campground_amenities
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.can_manage_campground(campground_id)));

DROP POLICY IF EXISTS campground_amenities_update_platform_admin
  ON public.campground_amenities;
DROP POLICY IF EXISTS campground_amenities_update_park_ops
  ON public.campground_amenities;
CREATE POLICY campground_amenities_update_park_ops
  ON public.campground_amenities
  FOR UPDATE TO authenticated
  USING ((SELECT public.can_manage_campground(campground_id)))
  WITH CHECK ((SELECT public.can_manage_campground(campground_id)));

DROP POLICY IF EXISTS campground_amenities_delete_platform_admin
  ON public.campground_amenities;
DROP POLICY IF EXISTS campground_amenities_delete_park_ops
  ON public.campground_amenities;
CREATE POLICY campground_amenities_delete_park_ops
  ON public.campground_amenities
  FOR DELETE TO authenticated
  USING ((SELECT public.can_manage_campground(campground_id)));

DROP POLICY IF EXISTS site_amenities_insert_platform_admin
  ON public.site_amenities;
DROP POLICY IF EXISTS site_amenities_insert_park_ops
  ON public.site_amenities;
CREATE POLICY site_amenities_insert_park_ops
  ON public.site_amenities
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.can_manage_site(site_id)));

DROP POLICY IF EXISTS site_amenities_update_platform_admin
  ON public.site_amenities;
DROP POLICY IF EXISTS site_amenities_update_park_ops
  ON public.site_amenities;
CREATE POLICY site_amenities_update_park_ops
  ON public.site_amenities
  FOR UPDATE TO authenticated
  USING ((SELECT public.can_manage_site(site_id)))
  WITH CHECK ((SELECT public.can_manage_site(site_id)));

DROP POLICY IF EXISTS site_amenities_delete_platform_admin
  ON public.site_amenities;
DROP POLICY IF EXISTS site_amenities_delete_park_ops
  ON public.site_amenities;
CREATE POLICY site_amenities_delete_park_ops
  ON public.site_amenities
  FOR DELETE TO authenticated
  USING ((SELECT public.can_manage_site(site_id)));

-- ---------------------------------------------------------------------------
-- site_availability_blocks: restore owner writes + support-admin any site
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS site_availability_blocks_select_platform_admin
  ON public.site_availability_blocks;
DROP POLICY IF EXISTS site_availability_blocks_select_support_admin
  ON public.site_availability_blocks;
CREATE POLICY site_availability_blocks_select_support_admin
  ON public.site_availability_blocks
  FOR SELECT TO authenticated
  USING ((SELECT public.is_support_admin()));

-- park_owner SELECT already exists from D4.

DROP POLICY IF EXISTS site_availability_blocks_insert_platform_admin
  ON public.site_availability_blocks;
DROP POLICY IF EXISTS site_availability_blocks_insert_park_ops
  ON public.site_availability_blocks;
CREATE POLICY site_availability_blocks_insert_park_ops
  ON public.site_availability_blocks
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.can_manage_site(site_id)));

DROP POLICY IF EXISTS site_availability_blocks_update_platform_admin
  ON public.site_availability_blocks;
DROP POLICY IF EXISTS site_availability_blocks_update_park_ops
  ON public.site_availability_blocks;
CREATE POLICY site_availability_blocks_update_park_ops
  ON public.site_availability_blocks
  FOR UPDATE TO authenticated
  USING ((SELECT public.can_manage_site(site_id)))
  WITH CHECK ((SELECT public.can_manage_site(site_id)));

DROP POLICY IF EXISTS site_availability_blocks_delete_platform_admin
  ON public.site_availability_blocks;
DROP POLICY IF EXISTS site_availability_blocks_delete_park_ops
  ON public.site_availability_blocks;
CREATE POLICY site_availability_blocks_delete_park_ops
  ON public.site_availability_blocks
  FOR DELETE TO authenticated
  USING ((SELECT public.can_manage_site(site_id)));

-- Keep legacy owner INSERT/UPDATE/DELETE names dropped (covered by park_ops).
DROP POLICY IF EXISTS site_availability_blocks_insert_park_owner
  ON public.site_availability_blocks;
DROP POLICY IF EXISTS site_availability_blocks_update_park_owner
  ON public.site_availability_blocks;
DROP POLICY IF EXISTS site_availability_blocks_delete_park_owner
  ON public.site_availability_blocks;

COMMENT ON TABLE public.site_availability_blocks IS
  'Owner blocks on site nights (D4 / E1). RLS: support admin any site; '
  'park owner SELECT + writes via can_manage_site; anon/guest none.';

-- ---------------------------------------------------------------------------
-- Storage: park-media writable by park ops for manageable campground prefix
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "park_media_platform_admin_select" ON storage.objects;
DROP POLICY IF EXISTS "park_media_park_ops_select" ON storage.objects;
CREATE POLICY "park_media_park_ops_select"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'park-media'
    AND (SELECT public.can_manage_park_media_object(name))
  );

DROP POLICY IF EXISTS "park_media_platform_admin_insert" ON storage.objects;
DROP POLICY IF EXISTS "park_media_park_ops_insert" ON storage.objects;
CREATE POLICY "park_media_park_ops_insert"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'park-media'
    AND (SELECT public.can_manage_park_media_object(name))
  );

DROP POLICY IF EXISTS "park_media_platform_admin_update" ON storage.objects;
DROP POLICY IF EXISTS "park_media_park_ops_update" ON storage.objects;
CREATE POLICY "park_media_park_ops_update"
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'park-media'
    AND (SELECT public.can_manage_park_media_object(name))
  )
  WITH CHECK (
    bucket_id = 'park-media'
    AND (SELECT public.can_manage_park_media_object(name))
  );

DROP POLICY IF EXISTS "park_media_platform_admin_delete" ON storage.objects;
DROP POLICY IF EXISTS "park_media_park_ops_delete" ON storage.objects;
CREATE POLICY "park_media_park_ops_delete"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'park-media'
    AND (SELECT public.can_manage_park_media_object(name))
  );

-- ---------------------------------------------------------------------------
-- get_campgrounds_admin: support = all; owner = owned; mask commission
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
  v_is_support boolean := public.is_support_admin();
  v_is_owner_role boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'authentication required'
      USING ERRCODE = '42501';
  END IF;

  IF v_is_support THEN
    RETURN QUERY
    SELECT v.*
    FROM public.v_campgrounds_admin AS v
    WHERE p_id IS NULL OR v.id = p_id
    ORDER BY v.name;
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.profiles AS p
    INNER JOIN public.user_roles AS r ON r.id = p.role_id
    WHERE p.id = v_uid
      AND p.deleted_at IS NULL
      AND r.code = 'owner'
  )
  INTO v_is_owner_role;

  IF NOT v_is_owner_role THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  -- Owners: scoped rows; commission columns nulled (platform commercial fields).
  RETURN QUERY
  SELECT
    v.id,
    v.owner_id,
    v.owner_full_name,
    v.owner_email,
    v.name,
    v.description,
    v.address,
    v.city,
    v.province,
    v.country,
    v.website,
    v.phone,
    v.active,
    NULL::integer AS commission_type_id,
    NULL::numeric AS commission_value,
    v.latitude,
    v.longitude,
    v.currency,
    v.cover_photo,
    NULL::text AS commission_type_name
  FROM public.v_campgrounds_admin AS v
  WHERE v.owner_id = v_uid
    AND (p_id IS NULL OR v.id = p_id)
  ORDER BY v.name;
END;
$$;

COMMENT ON FUNCTION public.get_campgrounds_admin(uuid) IS
  'Park catalog for park ops (E1). Support admin: all rows. Owner role: '
  'owned parks only with commission columns nulled. Direct view SELECT revoked.';

-- ---------------------------------------------------------------------------
-- Currency lock probe: park ops (not platform_admin-only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.campground_currency_lock_reason(
  p_campground_id uuid
)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT public.can_manage_campground(p_campground_id) THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  RETURN private.campground_currency_lock_reason(p_campground_id);
END;
$$;

COMMENT ON FUNCTION public.campground_currency_lock_reason(uuid) IS
  'Edit probe for listing-currency lock. Requires can_manage_campground (E1); '
  'core rule stays private (#52).';

REVOKE ALL ON FUNCTION public.campground_currency_lock_reason(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.campground_currency_lock_reason(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.campground_currency_lock_reason(uuid)
  TO authenticated;

COMMIT;

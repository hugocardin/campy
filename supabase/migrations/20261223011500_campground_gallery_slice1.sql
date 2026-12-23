-- Issue 163 slice 1: campground multi-photo gallery (schema, orphan-sweep, RPCs).
-- Leave issue 163 open (slices 2–4 are separate). No guest detail gallery UI.
-- Do not apply this migration to the shared Supabase project from the agent.

BEGIN;

-- ---------------------------------------------------------------------------
-- campgrounds.photos (ordered park-media URLs, same shape as sites.photos)
-- ---------------------------------------------------------------------------
ALTER TABLE public.campgrounds
  ADD COLUMN IF NOT EXISTS photos text[] NOT NULL DEFAULT '{}'::text[];

COMMENT ON COLUMN public.campgrounds.photos IS
  'Public image URLs for this campground gallery (Supabase Storage park-media '
  'bucket, path `{id}/gallery/…`). Empty array = no gallery photos. '
  'Cover stays in cover_photo. Cap: PARK_MEDIA_MAX_CAMPGROUND_PHOTOS (12).';

ALTER TABLE public.campgrounds
  DROP CONSTRAINT IF EXISTS campgrounds_photos_cap_chk;
ALTER TABLE public.campgrounds
  ADD CONSTRAINT campgrounds_photos_cap_chk
  CHECK (
    cardinality(photos) <= 12
    AND array_position(photos, NULL) IS NULL
  );

COMMENT ON CONSTRAINT campgrounds_photos_cap_chk ON public.campgrounds IS
  'Gallery length <= 12 (PARK_MEDIA_MAX_CAMPGROUND_PHOTOS) and no NULL entries.';

-- Park-ops reads photos via get_campgrounds_admin (SECURITY DEFINER). Column
-- SELECT lets append/remove re-read the row as the signed-in park-ops user.
GRANT SELECT (photos) ON TABLE public.campgrounds TO anon, authenticated;

-- Admin catalog view: append photos at the end so existing column order stays.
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
  c.photos
FROM public.campgrounds AS c
LEFT JOIN public.profiles AS p ON c.owner_id = p.id
LEFT JOIN public.commission_types AS ct ON ct.id = c.commission_type_id;

COMMENT ON VIEW public.v_campgrounds_admin IS
  'Admin catalog of all campgrounds + owner identity + commission type name '
  '+ gallery photos (direct SELECT revoked).';

REVOKE ALL ON TABLE public.v_campgrounds_admin FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Prefix validation for non-platform / non-trusted writers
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
    -- New parks start with an empty gallery unless a trusted/platform writer
    -- supplies park-media URLs. Cap is enforced by campgrounds_photos_cap_chk.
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

    -- website: empty/null OK; otherwise must look like http(s) URL.
    IF NEW.website IS DISTINCT FROM OLD.website
      AND NEW.website IS NOT NULL
      AND btrim(NEW.website) <> ''
      AND NEW.website !~* '^https?://'
    THEN
      RAISE EXCEPTION 'campgrounds website must be http(s) or empty'
        USING ERRCODE = '23514',
          DETAIL = 'website_invalid';
    END IF;

    -- cover_photo: null/blank OK; otherwise must be a park-media public object
    -- URL whose path is `{id}/cover/<object>` (no query/fragment, no `..`).
    -- Host is not pinned (local vs prod project URL); path + bucket are.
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

    -- photos: reject nulls. Keep entries already stored (including foreign/seed
    -- URLs) so park-ops can remove one foreign URL while another remains.
    -- Newly added entries must be this park's gallery object: one non-empty
    -- filename, no nested path, no literal or percent-encoded traversal.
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
  'BEFORE INSERT/UPDATE: non–platform_admin (and non-trusted) cannot change '
  'owner_id, commission, active, created_at; validates website + park-media '
  'cover path + park-scoped gallery photos (E1 / #140 / #163). '
  'Trusted = _campy_is_trusted_profile_writer (service_role / SQL editor).';

DROP TRIGGER IF EXISTS trg_campgrounds_protect_platform_fields
  ON public.campgrounds;
CREATE TRIGGER trg_campgrounds_protect_platform_fields
  BEFORE INSERT OR UPDATE ON public.campgrounds
  FOR EACH ROW
  EXECUTE FUNCTION public.campgrounds_protect_platform_fields();

-- Legacy BEFORE UPDATE trigger calls current_user_role_code() without a
-- schema qualifier. append/remove RPCs use search_path = '' (sites.photos
-- pattern), so pin this trigger's search_path or gallery writes fail.
CREATE OR REPLACE FUNCTION public.restrict_campground_updates()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- Trusted writers (service_role / SQL editor) have a NULL role code.
  -- `!=` used to treat that NULL as unknown and skip the check; keep that
  -- path by allowing _campy_is_trusted_profile_writer() explicitly.
  IF NOT public._campy_is_trusted_profile_writer()
    AND public.current_user_role_code() IS DISTINCT FROM 'platform_admin'
  THEN
    IF NEW.owner_id IS DISTINCT FROM OLD.owner_id
      OR NEW.commission_type_id IS DISTINCT FROM OLD.commission_type_id
      OR NEW.commission_value IS DISTINCT FROM OLD.commission_value
      OR NEW.active IS DISTINCT FROM OLD.active
    THEN
      RAISE EXCEPTION 'Only platform_admin can change owner, commission or active status';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.restrict_campground_updates() IS
  'BEFORE UPDATE: non-platform_admin cannot change owner_id, commission, or '
  'active. Trusted writers (service_role / SQL editor) may still change those '
  'fields. search_path pinned so park-media RPCs with search_path = '''' work.';

-- ---------------------------------------------------------------------------
-- Atomic append / remove (sites.photos pattern)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.append_campground_photo(
  p_campground_id uuid,
  p_photo_url text
)
RETURNS text[]
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_photos text[];
  v_url text;
  -- Keep in sync with PARK_MEDIA_MAX_CAMPGROUND_PHOTOS in lib/park-media.ts
  c_max constant integer := 12;
BEGIN
  IF p_photo_url IS NULL OR btrim(p_photo_url) = '' THEN
    RAISE EXCEPTION 'photo_url required' USING ERRCODE = '22023';
  END IF;

  v_url := btrim(p_photo_url);
  IF v_url ~ '\.\.'
    OR v_url ~* '%2e|%2f|%5c'
    OR v_url !~ (
      '^https?://[^/?#]+/storage/v1/object/public/park-media/'
      || p_campground_id::text
      || '/gallery/[^/?#%[:space:]]+$'
    )
  THEN
    RAISE EXCEPTION 'park_media_campground_photo_invalid'
      USING ERRCODE = '23514';
  END IF;

  -- Idempotent: a URL already stored is left in place and does not consume
  -- another cap slot, including when the gallery is already at the cap.
  UPDATE public.campgrounds AS c
  SET
    photos = CASE
      WHEN v_url = ANY (coalesce(c.photos, '{}'::text[])) THEN c.photos
      ELSE coalesce(c.photos, '{}'::text[]) || ARRAY[v_url]
    END,
    updated_at = now()
  WHERE c.id = p_campground_id
    AND (
      v_url = ANY (coalesce(c.photos, '{}'::text[]))
      OR cardinality(coalesce(c.photos, '{}'::text[])) < c_max
    )
  RETURNING c.photos INTO v_photos;

  IF NOT FOUND THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.campgrounds AS c
      WHERE c.id = p_campground_id
    ) THEN
      RAISE EXCEPTION 'campground not found' USING ERRCODE = 'P0002';
    END IF;
    RAISE EXCEPTION 'park_media_campground_photos_at_cap'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN v_photos;
END;
$$;

COMMENT ON FUNCTION public.append_campground_photo(uuid, text) IS
  'Atomically append one park-media gallery URL to campgrounds.photos when '
  'under the fixed 12-photo cap (park-ops RLS). Re-appending a URL already '
  'stored returns the current array and does not consume another slot.';

REVOKE ALL ON FUNCTION public.append_campground_photo(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.append_campground_photo(uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.append_campground_photo(uuid, text)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.remove_campground_photo(
  p_campground_id uuid,
  p_photo_url text
)
RETURNS text[]
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_photos text[];
  v_url text;
BEGIN
  IF p_photo_url IS NULL OR btrim(p_photo_url) = '' THEN
    RAISE EXCEPTION 'photo_url required' USING ERRCODE = '22023';
  END IF;

  v_url := btrim(p_photo_url);

  UPDATE public.campgrounds AS c
  SET
    photos = array_remove(coalesce(c.photos, '{}'::text[]), v_url),
    updated_at = now()
  WHERE c.id = p_campground_id
    AND v_url = ANY (coalesce(c.photos, '{}'::text[]))
  RETURNING c.photos INTO v_photos;

  IF NOT FOUND THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.campgrounds AS c
      WHERE c.id = p_campground_id
    ) THEN
      RAISE EXCEPTION 'campground not found' USING ERRCODE = 'P0002';
    END IF;
    RAISE EXCEPTION 'photo not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN v_photos;
END;
$$;

COMMENT ON FUNCTION public.remove_campground_photo(uuid, text) IS
  'Atomically remove one URL from campgrounds.photos (park-ops RLS).';

REVOKE ALL ON FUNCTION public.remove_campground_photo(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.remove_campground_photo(uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.remove_campground_photo(uuid, text)
  TO authenticated;

-- ---------------------------------------------------------------------------
-- Orphan sweep: keep gallery URLs referenced so they are never deleted
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.park_media_referenced_url_paths(
  p_project_url text
)
RETURNS TABLE(url text, path text)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT
    u.url,
    private.park_media_object_path_from_public_url(u.url, p_project_url) AS path
  FROM (
    SELECT btrim(c.cover_photo) AS url
    FROM public.campgrounds AS c
    WHERE c.cover_photo IS NOT NULL
      AND btrim(c.cover_photo) <> ''
    UNION ALL
    SELECT btrim(p.photo) AS url
    FROM public.campgrounds AS c
    CROSS JOIN LATERAL unnest(coalesce(c.photos, '{}'::text[])) AS p(photo)
    WHERE btrim(p.photo) <> ''
    UNION ALL
    SELECT btrim(p.photo) AS url
    FROM public.sites AS s
    CROSS JOIN LATERAL unnest(coalesce(s.photos, '{}'::text[])) AS p(photo)
    WHERE btrim(p.photo) <> ''
  ) AS u;
$$;

REVOKE ALL ON FUNCTION private.park_media_referenced_url_paths(text) FROM PUBLIC;

COMMENT ON FUNCTION public.list_orphan_park_media(text, integer, integer, text) IS
  'Service-role orphan candidates in park-media (storage.objects anti-join vs '
  'campgrounds.cover_photo / campgrounds.photos / sites.photos). Fail-closed on '
  'unparsed URLs. Keyset batch via p_limit/p_after/next_after (p_after exact, '
  'not btrim). Paths for storage.remove (#57 / #163).';

COMMIT;

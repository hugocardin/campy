-- E1 / #140 follow-up: tighten cover_photo validation in platform-fields trigger.
-- Idempotent — do not edit earlier park_ops_e1 migrations (already applied).

BEGIN;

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
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.campgrounds_protect_platform_fields() IS
  'BEFORE UPDATE: non–platform_admin (and non-trusted) cannot change owner_id, '
  'commission, active, created_at; validates website + park-media cover path '
  '(`/storage/v1/object/public/park-media/{id}/cover/…`, no ..) (E1 / #140). '
  'Trusted = _campy_is_trusted_profile_writer (service_role / SQL editor).';

COMMIT;

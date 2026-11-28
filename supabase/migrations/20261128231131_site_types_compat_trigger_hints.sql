-- Stable HINT values so app can map only these RAISE paths (not every 23514).

CREATE OR REPLACE FUNCTION public.site_types_enforce_sites_compatible()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RETURN NEW;
  END IF;

  IF NEW.is_lodging IS DISTINCT FROM OLD.is_lodging
     OR NEW.requires_max_rig IS DISTINCT FROM OLD.requires_max_rig
     OR NEW.allows_driveway IS DISTINCT FROM OLD.allows_driveway THEN

    IF NEW.is_lodging AND EXISTS (
      SELECT 1
      FROM public.sites AS s
      WHERE s.site_type_id = NEW.id
        AND (
          s.max_rig_length IS NOT NULL
          OR s.driveway_type IS NOT NULL
        )
    ) THEN
      RAISE EXCEPTION
        'site type % cannot become lodging while sites still have max_rig_length or driveway_type',
        NEW.code
        USING ERRCODE = 'check_violation',
              HINT = 'site_type_sites_incompatible';
    END IF;

    IF NEW.requires_max_rig AND EXISTS (
      SELECT 1
      FROM public.sites AS s
      WHERE s.site_type_id = NEW.id
        AND (s.max_rig_length IS NULL OR s.max_rig_length <= 0)
    ) THEN
      RAISE EXCEPTION
        'site type % requires max_rig_length > 0 but some sites are missing it',
        NEW.code
        USING ERRCODE = 'check_violation',
              HINT = 'site_type_sites_incompatible';
    END IF;

    IF NOT NEW.allows_driveway AND EXISTS (
      SELECT 1
      FROM public.sites AS s
      WHERE s.site_type_id = NEW.id
        AND s.driveway_type IS NOT NULL
    ) THEN
      RAISE EXCEPTION
        'site type % cannot clear allows_driveway while sites still have driveway_type',
        NEW.code
        USING ERRCODE = 'check_violation',
              HINT = 'site_type_sites_incompatible';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.protect_seeded_site_type_codes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.code IN ('TENT', 'RV', 'RV_AND_TENT', 'LODGING') THEN
      RAISE EXCEPTION 'seeded site type code % is protected', OLD.code
        USING ERRCODE = 'check_violation',
              HINT = 'site_type_code_protected';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.code IN ('TENT', 'RV', 'RV_AND_TENT', 'LODGING')
       AND NEW.code IS DISTINCT FROM OLD.code THEN
      RAISE EXCEPTION 'seeded site type code % cannot be renamed', OLD.code
        USING ERRCODE = 'check_violation',
              HINT = 'site_type_code_protected';
    END IF;
    IF NEW.code IN ('TENT', 'RV', 'RV_AND_TENT', 'LODGING')
       AND OLD.code IS DISTINCT FROM NEW.code THEN
      RAISE EXCEPTION 'cannot rename site type to protected code %', NEW.code
        USING ERRCODE = 'check_violation',
              HINT = 'site_type_code_protected';
    END IF;
    IF OLD.code IN ('TENT', 'RV', 'RV_AND_TENT', 'LODGING')
       AND (
         NEW.is_lodging IS DISTINCT FROM OLD.is_lodging
         OR NEW.requires_max_rig IS DISTINCT FROM OLD.requires_max_rig
         OR NEW.allows_driveway IS DISTINCT FROM OLD.allows_driveway
         OR NEW.guest_filterable IS DISTINCT FROM OLD.guest_filterable
       ) THEN
      RAISE EXCEPTION
        'seeded site type code % attributes are protected',
        OLD.code
        USING ERRCODE = 'check_violation',
              HINT = 'site_type_code_protected';
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

-- Extend protect_seeded_site_type_codes: seeded TENT/RV/RV_AND_TENT/LODGING
-- may still change labels, but behaviour flags are locked in SQL too
-- (app updateSiteTypeAction already rejects mismatched flags).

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
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.code IN ('TENT', 'RV', 'RV_AND_TENT', 'LODGING')
       AND NEW.code IS DISTINCT FROM OLD.code THEN
      RAISE EXCEPTION 'seeded site type code % cannot be renamed', OLD.code
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.code IN ('TENT', 'RV', 'RV_AND_TENT', 'LODGING')
       AND OLD.code IS DISTINCT FROM NEW.code THEN
      RAISE EXCEPTION 'cannot rename site type to protected code %', NEW.code
        USING ERRCODE = 'check_violation';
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
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.protect_seeded_site_type_codes() IS
  'Refuse rename/delete and attribute flips of TENT/RV/RV_AND_TENT/LODGING '
  '(labels remain editable). Keep in sync with PROTECTED_SITE_TYPE_CODES.';

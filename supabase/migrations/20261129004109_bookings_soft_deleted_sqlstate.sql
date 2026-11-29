-- #80 / PR #81: dedicated SQLSTATE for soft-deleted booking guest.

BEGIN;

CREATE OR REPLACE FUNCTION public.bookings_require_live_guest()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted_at timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id THEN
    RETURN NEW;
  END IF;

  SELECT p.deleted_at
  INTO v_deleted_at
  FROM public.profiles AS p
  WHERE p.id = NEW.user_id
  FOR SHARE;

  IF NOT FOUND THEN
    RETURN NEW; -- let bookings_user_id_fkey raise 23503
  END IF;

  IF v_deleted_at IS NOT NULL THEN
    -- U0001 = Campy user-defined: soft-deleted account (mapped in app).
    RAISE EXCEPTION 'Cannot book for a soft-deleted profile'
      USING ERRCODE = 'U0001',
            DETAIL = 'profiles.deleted_at is set';
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.bookings_require_live_guest() IS
  'BEFORE INSERT or real user_id change on bookings: require live guest (#80/#81). Missing profile → FK 23503; soft-deleted → U0001 (app: DB_ACCOUNT_DELETED). FOR SHARE vs anonymize. Skips no-op UPDATE OF user_id.';

COMMIT;

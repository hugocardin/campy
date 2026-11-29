-- #80 / PR #81: fix live-guest trigger false soft-delete + no-op UPDATE.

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
  -- Postgres fires UPDATE OF user_id when the column is in SET even if unchanged.
  -- Allow cancel/refund/etc. on bookings owned by already-anonymized guests.
  IF TG_OP = 'UPDATE' AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id THEN
    RETURN NEW;
  END IF;

  -- Lock without deleted_at filter so a missing row falls through to FK 23503.
  SELECT p.deleted_at
  INTO v_deleted_at
  FROM public.profiles AS p
  WHERE p.id = NEW.user_id
  FOR SHARE;

  IF NOT FOUND THEN
    RETURN NEW; -- let bookings_user_id_fkey raise 23503
  END IF;

  IF v_deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot book for a soft-deleted profile'
      USING ERRCODE = 'P0001',
            DETAIL = 'profiles.deleted_at is set';
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.bookings_require_live_guest() IS
  'BEFORE INSERT or real user_id change on bookings: require live guest (#80/#81). Missing profile → FK 23503; soft-deleted → P0001. FOR SHARE vs anonymize. Skips no-op UPDATE OF user_id.';

COMMIT;

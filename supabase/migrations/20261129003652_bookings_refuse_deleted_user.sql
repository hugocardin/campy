-- #80 / PR #81: revoke probing grant; enforce live guest on bookings writes.

BEGIN;

REVOKE ALL ON FUNCTION public._campy_profile_is_live(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_profile_is_live(uuid) FROM anon;
REVOKE ALL ON FUNCTION public._campy_profile_is_live(uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public._campy_profile_is_live(uuid) TO service_role;

COMMENT ON FUNCTION public._campy_profile_is_live(uuid) IS
  'True when the given profile exists and deleted_at IS NULL (#80/#81). service_role / SECURITY DEFINER callers only — not granted to authenticated (avoids probing other accounts). Phase D RPCs that take p_user_id should still call it; bookings also enforce via trigger.';

CREATE OR REPLACE FUNCTION public.bookings_require_live_guest()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- FOR SHARE serializes against anonymize's UPDATE on the profile row.
  PERFORM 1
  FROM public.profiles AS p
  WHERE p.id = NEW.user_id
    AND p.deleted_at IS NULL
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cannot book for a soft-deleted profile %',
      NEW.user_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.bookings_require_live_guest() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bookings_require_live_guest() FROM anon;
REVOKE ALL ON FUNCTION public.bookings_require_live_guest() FROM authenticated;

COMMENT ON FUNCTION public.bookings_require_live_guest() IS
  'BEFORE INSERT/UPDATE OF user_id on bookings: require live guest profile (#80/#81). FOR SHARE blocks concurrent anonymize.';

DROP TRIGGER IF EXISTS trg_bookings_require_live_guest ON public.bookings;
CREATE TRIGGER trg_bookings_require_live_guest
  BEFORE INSERT OR UPDATE OF user_id ON public.bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.bookings_require_live_guest();

COMMIT;

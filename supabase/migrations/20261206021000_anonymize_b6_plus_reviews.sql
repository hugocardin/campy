-- Urgent live fix (#100): #102 applied anonymize based on main, which still
-- SETs bookmarked_campgrounds (dropped by B6) and omits campground_bookmarks /
-- email_booking_updates. Account delete would fail against the live B6 schema.
-- Rebuild from B6 body + campground_reviews.author_display_name clear (#102).
-- CREATE OR REPLACE keeps existing EXECUTE grants (service_role).

CREATE OR REPLACE FUNCTION public.anonymize_profile_for_deletion(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_guest_role_id integer;
  v_anon_email text;
  v_pending integer;
  v_cancelled integer;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required'
      USING ERRCODE = '22023';
  END IF;

  -- Whole delete-account flow (Auth ban + scrub) must be one server path.
  IF NOT public._campy_is_trusted_profile_writer() THEN
    RAISE EXCEPTION 'anonymize_profile_for_deletion requires service_role'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('campy_platform_admin_roles'));

  IF EXISTS (
    SELECT 1
    FROM public.profiles AS p
    INNER JOIN public.user_roles AS r ON r.id = p.role_id
    WHERE p.id = p_user_id
      AND r.code = 'platform_admin'
      AND p.deleted_at IS NULL
  ) AND NOT EXISTS (
    SELECT 1
    FROM public.profiles AS p
    INNER JOIN public.user_roles AS r ON r.id = p.role_id
    WHERE p.id IS DISTINCT FROM p_user_id
      AND r.code = 'platform_admin'
      AND p.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'cannot anonymize the last platform_admin'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT r.id
  INTO STRICT v_guest_role_id
  FROM public.user_roles AS r
  WHERE r.code = 'user';

  v_anon_email := public._campy_anonymized_email(p_user_id);

  -- Trusted-writer path covers email; no GUC needed.
  -- Keep in sync with grant_profiles_authenticated_update_allowlist editable cols
  -- (+ email). New PII columns on profiles must be NULLed here.
  UPDATE public.profiles AS p
  SET
    full_name = NULL,
    email = v_anon_email,
    default_rig_length = NULL,
    preferred_rig_unit = NULL,
    preferred_site_type_id = NULL,
    notification_preferences = NULL,
    -- NOT NULL DEFAULT true: reset to default (cannot NULL). Same as a fresh signup.
    email_booking_updates = true,
    role_id = v_guest_role_id,
    deleted_at = COALESCE(p.deleted_at, now()),
    updated_at = now()
  WHERE p.id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'profile not found'
      USING ERRCODE = 'P0002';
  END IF;

  -- Bookmarks CASCADE on profile delete; explicit clear for soft-delete path.
  DELETE FROM public.campground_bookmarks AS b
  WHERE b.user_id = p_user_id;

  -- Free dates held by abandoned checkouts (#82/#83 review).
  SELECT public._campy_booking_status_id('pending') INTO v_pending;
  SELECT public._campy_booking_status_id('cancelled') INTO v_cancelled;
  IF v_pending IS NOT NULL AND v_cancelled IS NOT NULL THEN
    UPDATE public.bookings AS b
    SET
      status_id = v_cancelled,
      hold_expires_at = NULL,
      pending_since = NULL,
      updated_at = clock_timestamp()
    WHERE b.user_id = p_user_id
      AND b.status_id = v_pending;
  END IF;

  -- Strip review display names so public pages no longer show the name (#102).
  -- Table may exist from L2 live apply even when #102 is not yet merged.
  IF to_regclass('public.campground_reviews') IS NOT NULL THEN
    UPDATE public.campground_reviews AS r
    SET
      author_display_name = NULL,
      updated_at = now()
    WHERE r.user_id = p_user_id
      AND r.author_display_name IS NOT NULL;
  END IF;
END;
$$;

COMMENT ON FUNCTION public.anonymize_profile_for_deletion(uuid) IS
  'Soft-delete + strip PII + demote to user role; cancel open pending bookings; '
  'clear campground_bookmarks; reset email_booking_updates to DEFAULT true '
  '(NOT NULL — cannot NULL; B6 #100); clear campground_reviews.author_display_name '
  '(#102). service_role only. Keep Auth ban/scrub in the same server action. '
  'New profiles PII / editable columns must be cleared here. Last-admin guard '
  'excludes soft-deleted profiles.';

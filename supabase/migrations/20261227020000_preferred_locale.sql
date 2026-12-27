-- Issue 242: persist preferred UI language on profiles.
-- Leave issue 242 open. Apply after merge. Do not apply to shared/live
-- Supabase from this PR. Latest main migration is
-- 20261227010000_display_currency_exchange_rates.sql.

BEGIN;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS preferred_locale text;

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_preferred_locale_chk;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_preferred_locale_chk
  CHECK (
    preferred_locale IS NULL
    OR preferred_locale IN ('en', 'fr', 'es')
  );

COMMENT ON COLUMN public.profiles.preferred_locale IS
  'Guest UI language en/fr/es. NULL until the header switcher or sign-up seed sets it (#242).';

SELECT private.grant_profiles_authenticated_update_allowlist(
  ARRAY[
    'full_name',
    'default_rig_length',
    'preferred_rig_unit',
    'preferred_site_type_id',
    'email_booking_updates',
    'email_on_new_message',
    'preferred_currency',
    'preferred_locale'
  ]
);

-- Keep anonymize in sync: clear preferred_locale with preferred_currency.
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

  UPDATE public.profiles AS p
  SET
    full_name = NULL,
    email = v_anon_email,
    default_rig_length = NULL,
    preferred_rig_unit = NULL,
    preferred_site_type_id = NULL,
    notification_preferences = NULL,
    email_booking_updates = true,
    email_on_new_message = true,
    preferred_currency = NULL,
    preferred_locale = NULL,
    role_id = v_guest_role_id,
    deleted_at = COALESCE(p.deleted_at, now()),
    updated_at = now()
  WHERE p.id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'profile not found'
      USING ERRCODE = 'P0002';
  END IF;

  DELETE FROM public.campground_bookmarks AS b
  WHERE b.user_id = p_user_id;

  IF to_regclass('public.notifications') IS NOT NULL THEN
    DELETE FROM public.notifications AS n
    WHERE n.recipient_user_id = p_user_id;
  END IF;

  IF to_regclass('public.user_notification_preferences') IS NOT NULL THEN
    DELETE FROM public.user_notification_preferences AS pref
    WHERE pref.user_id = p_user_id;
  END IF;

  IF to_regclass('public.campground_review_flags') IS NOT NULL THEN
    DELETE FROM public.campground_review_flags AS f
    WHERE f.reporter_id = p_user_id;
  END IF;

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
  'Soft-delete + strip PII + demote to user; reset email_booking_updates and '
  'email_on_new_message; clear preferred_currency, preferred_locale, '
  'campground_bookmarks, notifications, and notification preferences; delete '
  'all campground_review_flags (incl. actioned) for reporter privacy over audit; '
  'cancel open pending bookings (#80/#82/B6/#103/#235/#241/#242); clear '
  'campground_reviews.author_display_name (#102). service_role only.';

COMMIT;

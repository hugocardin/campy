-- B6 review follow-up (#100):
--   * email_booking_updates boolean (guest-writable); stop guest UPDATE on
--     unconstrained notification_preferences jsonb
--   * campground_bookmarks INSERT WITH CHECK: active park via v_campgrounds
--   * anonymize clears the boolean column
-- Idempotent: safe to re-run.

BEGIN;

-- ---------------------------------------------------------------------------
-- Typed preference column (replaces guest writes to jsonb)
-- ---------------------------------------------------------------------------
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS email_booking_updates boolean;

-- Backfill from legacy jsonb key when present; else true (opt-out model).
-- Applied live: this UPDATE touched every NULL row and bumped updated_at via
-- trg_profiles_set_updated_at. Prefer ADD COLUMN ... NOT NULL DEFAULT true
-- (metadata-only) + sparse UPDATE for future backfills — see 20261206020000_*.
UPDATE public.profiles AS p
SET email_booking_updates = CASE
  WHEN p.notification_preferences ? 'email_booking_updates'
       AND jsonb_typeof(p.notification_preferences -> 'email_booking_updates') = 'boolean'
    THEN (p.notification_preferences ->> 'email_booking_updates')::boolean
  ELSE true
END
WHERE p.email_booking_updates IS NULL;

ALTER TABLE public.profiles
  ALTER COLUMN email_booking_updates SET DEFAULT true;

ALTER TABLE public.profiles
  ALTER COLUMN email_booking_updates SET NOT NULL;

COMMENT ON COLUMN public.profiles.email_booking_updates IS
  'Guest wants booking confirmation emails (B6). Default true; Edge Function '
  'skips send when false (skipped=email_pref_opt_out).';

-- jsonb remains for future server use; guests no longer UPDATE it.
COMMENT ON COLUMN public.profiles.notification_preferences IS
  'Legacy jsonb prefs bag. Guest writes moved to email_booking_updates (B6 #100). '
  'Not in authenticated UPDATE allow-list (classified as known_server_cols).';

-- Classify legacy jsonb as server-owned so the allow-list helper does not RAISE.
CREATE OR REPLACE FUNCTION private.grant_profiles_authenticated_update_allowlist(
  p_expected_editable text[]
)
RETURNS text[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  known_server_cols text[] := ARRAY[
    'id',
    'role_id',
    'email',
    'created_at',
    'updated_at',
    'deleted_at',
    'notification_preferences'
  ];
  live_cols text[];
  grant_cols text[];
  missing_expected text[];
  unexpected_live text[];
  grant_list text;
  col text;
BEGIN
  IF p_expected_editable IS NULL
     OR coalesce(array_length(p_expected_editable, 1), 0) = 0 THEN
    RAISE EXCEPTION
      'grant_profiles_authenticated_update_allowlist: expected_editable must be non-empty'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT coalesce(array_agg(c.column_name::text ORDER BY c.column_name), ARRAY[]::text[])
  INTO live_cols
  FROM information_schema.columns AS c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'profiles';

  RAISE NOTICE 'profiles live columns: %', array_to_string(live_cols, ', ');

  SELECT coalesce(array_agg(c ORDER BY c), ARRAY[]::text[])
  INTO grant_cols
  FROM unnest(p_expected_editable) AS c
  WHERE c = ANY (live_cols);

  SELECT coalesce(array_agg(c ORDER BY c), ARRAY[]::text[])
  INTO missing_expected
  FROM unnest(p_expected_editable) AS c
  WHERE NOT (c = ANY (live_cols));

  IF coalesce(array_length(missing_expected, 1), 0) > 0 THEN
    RAISE NOTICE
      'Expected editable profiles columns missing on live (skipped): %',
      array_to_string(missing_expected, ', ');
  END IF;

  SELECT coalesce(array_agg(c ORDER BY c), ARRAY[]::text[])
  INTO unexpected_live
  FROM unnest(live_cols) AS c
  WHERE NOT (c = ANY (known_server_cols) OR c = ANY (p_expected_editable));

  IF coalesce(array_length(unexpected_live, 1), 0) > 0 THEN
    RAISE EXCEPTION
      'Unexpected profiles columns (add to expected_editable allow-list or known_server_cols before GRANT): %',
      array_to_string(unexpected_live, ', ')
      USING ERRCODE = 'P0001';
  END IF;

  IF coalesce(array_length(grant_cols, 1), 0) = 0 THEN
    RAISE EXCEPTION
      'No profiles columns in expected_editable ∩ live; live cols were: %',
      array_to_string(live_cols, ', ')
      USING ERRCODE = 'P0001';
  END IF;

  FOREACH col IN ARRAY live_cols
  LOOP
    EXECUTE format(
      'REVOKE UPDATE (%I) ON TABLE public.profiles FROM authenticated',
      col
    );
  END LOOP;

  SELECT string_agg(format('%I', c), ', ' ORDER BY c)
  INTO grant_list
  FROM unnest(grant_cols) AS c;

  RAISE NOTICE 'Final GRANT UPDATE (%) ON public.profiles TO authenticated', grant_list;
  EXECUTE format(
    'GRANT UPDATE (%s) ON TABLE public.profiles TO authenticated',
    grant_list
  );

  RETURN grant_cols;
END;
$$;

COMMENT ON FUNCTION private.grant_profiles_authenticated_update_allowlist(text[]) IS
  'Fail-closed: GRANT UPDATE (expected_editable ∩ live) on public.profiles TO authenticated. '
  'Unexpected live cols RAISE. known_server_cols includes deleted_at + legacy '
  'notification_preferences (B6 #100; guest writes use email_booking_updates).';

SELECT private.grant_profiles_authenticated_update_allowlist(
  ARRAY[
    'full_name',
    'default_rig_length',
    'preferred_rig_unit',
    'preferred_site_type_id',
    'email_booking_updates'
  ]
);

-- ---------------------------------------------------------------------------
-- Bookmarks INSERT: only active parks (defense in depth vs PostgREST)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS campground_bookmarks_insert_own ON public.campground_bookmarks;

CREATE POLICY campground_bookmarks_insert_own ON public.campground_bookmarks
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.v_campgrounds AS v
      WHERE v.id = campground_id
    )
  );

COMMENT ON POLICY campground_bookmarks_insert_own ON public.campground_bookmarks IS
  'Own-row insert; campground must be visible via v_campgrounds (active). '
  'Delete stays own-row only so guests can unsave inactive parks (B6 #100).';

-- ---------------------------------------------------------------------------
-- Anonymize: clear boolean; keep jsonb NULL
-- ---------------------------------------------------------------------------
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
END;
$$;

COMMENT ON FUNCTION public.anonymize_profile_for_deletion(uuid) IS
  'Soft-delete + strip PII + demote to user role; cancel open pending bookings; '
  'clear campground_bookmarks; reset email_booking_updates (B6 #100). '
  'service_role only.';

COMMIT;

-- B6: campground bookmarks join table + notification prefs documentation.
--
-- Live already had unused profiles columns:
--   * bookmarked_campgrounds uuid[] (never wired in app)
--   * notification_preferences jsonb default '{}'
-- Brief asks for a proper user ↔ campground join. Migrate any array rows
-- (none expected), drop the array column, keep jsonb prefs with a documented
-- shape (email_booking_updates boolean).
--
-- RLS: own rows only on campground_bookmarks.
-- Idempotent: safe to re-run.

BEGIN;

-- ---------------------------------------------------------------------------
-- Join table: guest bookmarks
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.campground_bookmarks (
  user_id uuid NOT NULL,
  campground_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT campground_bookmarks_pkey PRIMARY KEY (user_id, campground_id)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'campground_bookmarks_user_id_fkey'
      AND conrelid = 'public.campground_bookmarks'::regclass
  ) THEN
    ALTER TABLE public.campground_bookmarks
      ADD CONSTRAINT campground_bookmarks_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES public.profiles (id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'campground_bookmarks_campground_id_fkey'
      AND conrelid = 'public.campground_bookmarks'::regclass
  ) THEN
    ALTER TABLE public.campground_bookmarks
      ADD CONSTRAINT campground_bookmarks_campground_id_fkey
      FOREIGN KEY (campground_id) REFERENCES public.campgrounds (id)
      ON DELETE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS campground_bookmarks_user_created_idx
  ON public.campground_bookmarks (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS campground_bookmarks_campground_id_idx
  ON public.campground_bookmarks (campground_id);

COMMENT ON TABLE public.campground_bookmarks IS
  'Guest-saved campgrounds (B6). Own-row RLS; CASCADE on profile/campground delete.';

COMMENT ON COLUMN public.campground_bookmarks.user_id IS
  'Guest who saved the park. FK → profiles(id) ON DELETE CASCADE.';

COMMENT ON COLUMN public.campground_bookmarks.campground_id IS
  'Saved park. FK → campgrounds(id) ON DELETE CASCADE.';

COMMENT ON COLUMN public.campground_bookmarks.created_at IS
  'When the guest bookmarked the park.';

-- ---------------------------------------------------------------------------
-- Migrate legacy uuid[] → join (no-op when empty / column already dropped)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'profiles'
      AND column_name = 'bookmarked_campgrounds'
  ) THEN
    INSERT INTO public.campground_bookmarks (user_id, campground_id)
    SELECT p.id, c.id
    FROM public.profiles AS p
    CROSS JOIN LATERAL unnest(COALESCE(p.bookmarked_campgrounds, ARRAY[]::uuid[])) AS u(campground_id)
    INNER JOIN public.campgrounds AS c ON c.id = u.campground_id
    ON CONFLICT DO NOTHING;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Drop unused array column; re-grant profiles UPDATE allow-list
-- ---------------------------------------------------------------------------
ALTER TABLE public.profiles
  DROP COLUMN IF EXISTS bookmarked_campgrounds;

COMMENT ON COLUMN public.profiles.notification_preferences IS
  'Guest notification prefs (jsonb). Known key: email_booking_updates (boolean). '
  'Missing key → app treats as true (opt-out). B6 stores prefs only; no send wiring.';

-- Ensure default for new rows / cleared prefs.
ALTER TABLE public.profiles
  ALTER COLUMN notification_preferences SET DEFAULT '{}'::jsonb;

SELECT private.grant_profiles_authenticated_update_allowlist(
  ARRAY[
    'full_name',
    'default_rig_length',
    'preferred_rig_unit',
    'preferred_site_type_id',
    'notification_preferences'
  ]
);

-- ---------------------------------------------------------------------------
-- RLS: own rows only
-- ---------------------------------------------------------------------------
ALTER TABLE public.campground_bookmarks ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'campground_bookmarks'
  LOOP
    RAISE NOTICE 'Dropping policy public.campground_bookmarks : %', pol.policyname;
    EXECUTE format(
      'DROP POLICY IF EXISTS %I ON public.campground_bookmarks',
      pol.policyname
    );
  END LOOP;
END $$;

CREATE POLICY campground_bookmarks_select_own ON public.campground_bookmarks
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

CREATE POLICY campground_bookmarks_insert_own ON public.campground_bookmarks
  FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));

CREATE POLICY campground_bookmarks_delete_own ON public.campground_bookmarks
  FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()));

REVOKE ALL ON TABLE public.campground_bookmarks FROM PUBLIC;
REVOKE ALL ON TABLE public.campground_bookmarks FROM anon;
REVOKE ALL ON TABLE public.campground_bookmarks FROM authenticated;

GRANT SELECT, INSERT, DELETE ON TABLE public.campground_bookmarks TO authenticated;
GRANT ALL ON TABLE public.campground_bookmarks TO service_role;

-- ---------------------------------------------------------------------------
-- Anonymize: delete bookmarks; stop clearing dropped array column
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
END;
$$;

COMMENT ON FUNCTION public.anonymize_profile_for_deletion(uuid) IS
  'Soft-delete + strip PII + demote to user role; cancel open pending bookings; '
  'clear campground_bookmarks (B6). service_role only. Keep Auth ban/scrub in the '
  'same server action. New profiles PII columns must be cleared here. Last-admin '
  'guard excludes soft-deleted profiles.';

COMMIT;

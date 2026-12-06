--
-- PostgreSQL database dump
--



-- Dumped from database version 17.11
-- Dumped by pg_dump version 17.12 (Ubuntu 17.12-1.pgdg24.04+1)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA IF NOT EXISTS public;


--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA public IS 'standard public schema';


--
-- Name: _campy_anonymized_email(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public._campy_anonymized_email(p_user_id uuid) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    SET search_path TO ''
    AS $$
  SELECT 'deleted-' || p_user_id::text || '@anonymized.invalid';
$$;


--
-- Name: FUNCTION _campy_anonymized_email(p_user_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public._campy_anonymized_email(p_user_id uuid) IS 'Tombstone profiles/auth email for account erasure (#80). Keep Auth Admin scrub in sync.';


--
-- Name: _campy_booking_status_id(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public._campy_booking_status_id(p_name text) RETURNS integer
    LANGUAGE sql STABLE
    AS $$
  SELECT bs.id
  FROM public.booking_statuses AS bs
  WHERE bs.name = p_name;
$$;


--
-- Name: FUNCTION _campy_booking_status_id(p_name text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public._campy_booking_status_id(p_name text) IS 'Lookup booking_statuses.id by name (#82). SECURITY INVOKER; EXECUTE service_role only. Called from DEFINER triggers/RPCs.';


--
-- Name: _campy_caller_is_live(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public._campy_caller_is_live() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles AS p
    WHERE p.id = (SELECT auth.uid())
      AND p.deleted_at IS NULL
  );
$$;


--
-- Name: FUNCTION _campy_caller_is_live(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public._campy_caller_is_live() IS 'True when auth.uid() has a non-soft-deleted profile. JWT-only: false for service_role / SQL Editor (auth.uid() NULL). Phase D write RPCs should use _campy_write_caller_allowed() instead of this alone.';


--
-- Name: _campy_is_trusted_profile_writer(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public._campy_is_trusted_profile_writer() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT
    COALESCE(
      auth.role(),
      NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
      current_setting('request.jwt.claim.role', true),
      ''
    ) = 'service_role'
    OR session_user IN ('postgres', 'supabase_admin');
$$;


--
-- Name: FUNCTION _campy_is_trusted_profile_writer(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public._campy_is_trusted_profile_writer() IS 'True for service_role JWT (auth.role() / jwt.claims jsonb / legacy claim GUC) or session_user postgres/supabase_admin. Used by profile role/email lock. Does NOT include supabase_auth_admin (email sync uses a narrow check).';


--
-- Name: _campy_lock_site_availability(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public._campy_lock_site_availability(p_site_id uuid) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  IF p_site_id IS NULL THEN
    RAISE EXCEPTION 'site id required for availability lock'
      USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(
    hashtext('campy_site_avail'),
    hashtext(p_site_id::text)
  );
END;
$$;


--
-- Name: FUNCTION _campy_lock_site_availability(p_site_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public._campy_lock_site_availability(p_site_id uuid) IS 'Transaction-scoped advisory lock for site availability vs bookings (#86). Closes the check-then-insert race under READ COMMITTED (Supabase default): the next statement takes a fresh snapshot after the lock. Do not run D5 at REPEATABLE READ / SERIALIZABLE without a different serialization strategy. Triggers call it; D5 create RPC should call it before check+INSERT. service_role / DEFINER callers only.';


--
-- Name: _campy_normalize_owner_reply(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public._campy_normalize_owner_reply(p_reply text) RETURNS text
    LANGUAGE plpgsql IMMUTABLE
    AS $$
DECLARE
  v text := p_reply;
  v_visible text;
BEGIN
  IF v IS NULL THEN
    RETURN NULL;
  END IF;

  v := replace(v, E'\r\n', E'\n');
  v := replace(v, E'\r', E'\n');
  -- NBSP and other Zs / line separators → regular space (keep LF)
  v := regexp_replace(
    v,
    U&'[\00A0\1680\2000-\200A\2028\2029\202F\205F\3000]',
    ' ',
    'g'
  );
  -- Invisible only in stored text: ZWSP / word-joiner / BOM.
  -- Keep ZWNJ (U+200C) and ZWJ (U+200D) for emoji sequences / scripts.
  v := regexp_replace(
    v,
    U&'[\200B\2060\FEFF]',
    '',
    'g'
  );
  v := NULLIF(btrim(v, E' \n\t'), '');

  -- Visibility: ZWJ/ZWNJ alone must not create an invisible public reply.
  IF v IS NOT NULL THEN
    v_visible := regexp_replace(
      v,
      U&'[\200B-\200D\2060\FEFF[:space:]]',
      '',
      'g'
    );
    IF v_visible = '' THEN
      RETURN NULL;
    END IF;
  END IF;

  RETURN v;
END;
$$;


--
-- Name: FUNCTION _campy_normalize_owner_reply(p_reply text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public._campy_normalize_owner_reply(p_reply text) IS 'Normalize owner_reply: CRLF→LF, Unicode spaces→space, strip ZWSP/WJ/BOM (keep ZWNJ/ZWJ in stored text); ZWJ/ZWNJ/space-only → NULL. L2.5 (#118).';


--
-- Name: _campy_normalize_profile_email(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public._campy_normalize_profile_email(p_user_id uuid, p_auth_email text) RETURNS text
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  email_nullable boolean;
BEGIN
  IF p_auth_email IS NOT NULL THEN
    RETURN p_auth_email;
  END IF;

  SELECT (c.is_nullable = 'YES')
  INTO email_nullable
  FROM information_schema.columns AS c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'profiles'
    AND c.column_name = 'email';

  IF coalesce(email_nullable, true) THEN
    RETURN NULL;
  END IF;

  RETURN p_user_id::text || '@no-email.invalid';
END;
$$;


--
-- Name: FUNCTION _campy_normalize_profile_email(p_user_id uuid, p_auth_email text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public._campy_normalize_profile_email(p_user_id uuid, p_auth_email text) IS 'Map auth.users.email into profiles.email: keep value, or NULL if column nullable, else id||@no-email.invalid. Used by handle_new_user and sync_email_on_update.';


--
-- Name: _campy_owner_hide_blocked(timestamp with time zone, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public._campy_owner_hide_blocked(p_elevated_unhide_at timestamp with time zone, p_caller_elevated boolean) RETURNS boolean
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
  SELECT (NOT COALESCE(p_caller_elevated, false))
    AND p_elevated_unhide_at IS NOT NULL;
$$;


--
-- Name: FUNCTION _campy_owner_hide_blocked(p_elevated_unhide_at timestamp with time zone, p_caller_elevated boolean); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public._campy_owner_hide_blocked(p_elevated_unhide_at timestamp with time zone, p_caller_elevated boolean) IS 'Hugo L2.4a: true when a non-elevated caller must not hide because elevated_unhide_at is set. Shared by campground_reviews_can_hide, campground_reviews_moderation_caps, and set_campground_review_hidden (#103/#127). Does not check hide_rate_limited.';


--
-- Name: _campy_profile_is_live(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public._campy_profile_is_live(p_user_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles AS p
    WHERE p.id = p_user_id
      AND p.deleted_at IS NULL
  );
$$;


--
-- Name: FUNCTION _campy_profile_is_live(p_user_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public._campy_profile_is_live(p_user_id uuid) IS 'True when the given profile exists and deleted_at IS NULL (#80/#81). service_role / SECURITY DEFINER callers only — not granted to authenticated (avoids probing other accounts). Phase D RPCs that take p_user_id should still call it; bookings also enforce via trigger.';


--
-- Name: _campy_write_caller_allowed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public._campy_write_caller_allowed() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT public._campy_is_trusted_profile_writer()
      OR public._campy_caller_is_live();
$$;


--
-- Name: FUNCTION _campy_write_caller_allowed(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public._campy_write_caller_allowed() IS 'Phase D write-RPC gate (#80/#81): service_role/trusted writers OR a live JWT user. Pair with _campy_profile_is_live(p_user_id) when the RPC acts on behalf of a guest.';


--
-- Name: _geocode_rate_limit_take_fixed(text, double precision, double precision); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public._geocode_rate_limit_take_fixed(p_key text, p_capacity double precision, p_refill_per_ms double precision) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_key text;
  v_now timestamptz := clock_timestamp();
  v_tokens double precision;
  v_updated timestamptz;
  v_elapsed_ms double precision;
BEGIN
  v_key := left(btrim(coalesce(p_key, '')), 200);
  IF v_key = '' THEN
    RETURN false;
  END IF;

  -- Ensure row exists (race-safe), then lock.
  INSERT INTO public.geocode_rate_buckets (bucket_key, tokens, updated_at)
  VALUES (v_key, p_capacity, v_now)
  ON CONFLICT (bucket_key) DO NOTHING;

  SELECT b.tokens, b.updated_at
  INTO v_tokens, v_updated
  FROM public.geocode_rate_buckets AS b
  WHERE b.bucket_key = v_key
  FOR UPDATE;

  v_elapsed_ms := GREATEST(
    0,
    EXTRACT(EPOCH FROM (v_now - v_updated)) * 1000.0
  );
  v_tokens := LEAST(p_capacity, v_tokens + v_elapsed_ms * p_refill_per_ms);

  IF v_tokens < 1 THEN
    UPDATE public.geocode_rate_buckets
    SET tokens = v_tokens, updated_at = v_now
    WHERE bucket_key = v_key;
    RETURN false;
  END IF;

  UPDATE public.geocode_rate_buckets
  SET tokens = v_tokens - 1, updated_at = v_now
  WHERE bucket_key = v_key;
  RETURN true;
END;
$$;


--
-- Name: amenity_code_canonical_key(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.amenity_code_canonical_key(code text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    SET search_path TO ''
    AS $$
  SELECT nullif(
    regexp_replace(upper(btrim(coalesce(code, ''))), '[^A-Z0-9]+', '_', 'g'),
    ''
  );
$$;


--
-- Name: FUNCTION amenity_code_canonical_key(code text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.amenity_code_canonical_key(code text) IS 'Canonical amenity key (#24): PET FRIENDLY → PET_FRIENDLY. search_path locked.';


--
-- Name: anonymize_profile_for_deletion(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.anonymize_profile_for_deletion(p_user_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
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

  -- Bookmarks CASCADE on profile delete; explicit clear for soft-delete path.
  DELETE FROM public.campground_bookmarks AS b
  WHERE b.user_id = p_user_id;

  -- Intentional: delete all flags (incl. actioned) for reporter privacy over audit.
  IF to_regclass('public.campground_review_flags') IS NOT NULL THEN
    DELETE FROM public.campground_review_flags AS f
    WHERE f.reporter_id = p_user_id;
  END IF;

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


--
-- Name: FUNCTION anonymize_profile_for_deletion(p_user_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.anonymize_profile_for_deletion(p_user_id uuid) IS 'Soft-delete + strip PII + demote to user; reset email_booking_updates; clear campground_bookmarks; delete all campground_review_flags (incl. actioned) for reporter privacy over audit; cancel open pending bookings (#80/#82/B6/#103); clear campground_reviews.author_display_name (#102). service_role only.';


--
-- Name: append_site_photo(uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.append_site_photo(p_campground_id uuid, p_site_id uuid, p_photo_url text) RETURNS text[]
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_photos text[];
  -- Keep in sync with PARK_MEDIA_MAX_SITE_PHOTOS in lib/park-media.ts
  c_max constant integer := 12;
BEGIN
  IF p_photo_url IS NULL OR btrim(p_photo_url) = '' THEN
    RAISE EXCEPTION 'photo_url required' USING ERRCODE = '22023';
  END IF;

  UPDATE public.sites AS s
  SET
    photos = coalesce(s.photos, '{}'::text[]) || ARRAY[p_photo_url],
    updated_at = now()
  WHERE s.id = p_site_id
    AND s.campground_id = p_campground_id
    AND cardinality(coalesce(s.photos, '{}'::text[])) < c_max
  RETURNING s.photos INTO v_photos;

  IF NOT FOUND THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.sites AS s
      WHERE s.id = p_site_id
        AND s.campground_id = p_campground_id
    ) THEN
      RAISE EXCEPTION 'site not found' USING ERRCODE = 'P0002';
    END IF;
    -- Marker string is matched in appendSitePhotoAction (not bare P0001).
    RAISE EXCEPTION 'park_media_site_photos_at_cap'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN v_photos;
END;
$$;


--
-- Name: FUNCTION append_site_photo(p_campground_id uuid, p_site_id uuid, p_photo_url text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.append_site_photo(p_campground_id uuid, p_site_id uuid, p_photo_url text) IS 'Atomically append one URL to sites.photos when under the fixed 12-photo cap (platform-admin RLS).';


--
-- Name: booking_max_nights(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_max_nights() RETURNS integer
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  SELECT 90;
$$;


--
-- Name: FUNCTION booking_max_nights(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.booking_max_nights() IS 'Max nights for one guest booking / dated search. Keep in sync with BOOKING_MAX_NIGHTS in lib/bookings/create.ts and create_booking.';


--
-- Name: bookings_pending_hold_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.bookings_pending_hold_guard() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_pending integer;
  v_cancelled integer;
  v_open integer;
  v_max_hold interval := interval '2 hours';
  v_ttl interval := interval '30 minutes';
  v_max_open integer := 3;
  v_entering_pending boolean;
  v_cap timestamptz;
BEGIN
  SELECT public._campy_booking_status_id('pending') INTO v_pending;
  SELECT public._campy_booking_status_id('cancelled') INTO v_cancelled;

  IF v_pending IS NULL OR v_cancelled IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing pending/cancelled'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.status_id IS DISTINCT FROM v_pending THEN
    NEW.hold_expires_at := NULL;
    NEW.pending_since := NULL;
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('bookings_pending_cap:' || NEW.user_id::text, 0)
  );

  v_entering_pending :=
    TG_OP = 'INSERT'
    OR OLD.status_id IS DISTINCT FROM v_pending;

  -- Inline release only on INSERT (create path). Stay-pending / multi-row UPDATE
  -- must not cancel sibling targets of the same statement (tuple-already-modified).
  -- Phase D create RPC should also release overlapping expired holds for the site.
  IF TG_OP = 'INSERT' THEN
    UPDATE public.bookings AS b
    SET
      status_id = v_cancelled,
      hold_expires_at = NULL,
      pending_since = NULL,
      updated_at = clock_timestamp()
    WHERE b.user_id = NEW.user_id
      AND b.status_id = v_pending
      AND b.hold_expires_at IS NOT NULL
      AND b.hold_expires_at <= clock_timestamp()
      AND b.id IS DISTINCT FROM NEW.id;
  END IF;

  IF v_entering_pending THEN
    NEW.pending_since := clock_timestamp();
  ELSE
    -- Callers cannot move the window start.
    NEW.pending_since := COALESCE(
      OLD.pending_since,
      NEW.created_at,
      clock_timestamp()
    );
  END IF;

  v_cap := NEW.pending_since + v_max_hold;

  IF NEW.hold_expires_at IS NULL THEN
    IF v_entering_pending THEN
      NEW.hold_expires_at := LEAST(clock_timestamp() + v_ttl, v_cap);
    ELSIF TG_OP = 'UPDATE' THEN
      -- Preserve prior expiry (may already be past — sweeper / create RPC clear it).
      NEW.hold_expires_at := OLD.hold_expires_at;
    END IF;
  ELSIF NEW.hold_expires_at > v_cap THEN
    NEW.hold_expires_at := v_cap;
  END IF;

  -- Entering pending with a past client-supplied expiry → stub fresh TTL.
  -- Stay-pending: leave an already-expired hold alone (do not revive).
  IF v_entering_pending
     AND NEW.hold_expires_at IS NOT NULL
     AND NEW.hold_expires_at <= clock_timestamp() THEN
    NEW.hold_expires_at := LEAST(clock_timestamp() + v_ttl, v_cap);
  END IF;

  SELECT COUNT(*)::integer
  INTO v_open
  FROM public.bookings AS b
  WHERE b.user_id = NEW.user_id
    AND b.status_id = v_pending
    AND (b.hold_expires_at IS NULL OR b.hold_expires_at > clock_timestamp())
    AND (TG_OP = 'INSERT' OR b.id IS DISTINCT FROM NEW.id);

  IF v_open >= v_max_open THEN
    RAISE EXCEPTION 'Too many open pending booking holds'
      USING ERRCODE = 'U0002',
            DETAIL = format('max_open_pending=%s', v_max_open);
  END IF;

  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION bookings_pending_hold_guard(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.bookings_pending_hold_guard() IS 'BEFORE INSERT/UPDATE: stub/clamp pending hold_expires_at (TTL 30m, cap pending_since+2h), set/clear pending_since, INSERT-only cancel of caller expired holds, advisory-lock + cap open pending at 3 (#82/#83). Stay-pending UPDATE does not re-stub NULL or revive expired holds; callers cannot move pending_since.';


--
-- Name: bookings_refuse_blocked_dates(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.bookings_refuse_blocked_dates() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_pending int;
  v_confirmed int;
BEGIN
  v_pending := public._campy_booking_status_id('pending');
  v_confirmed := public._campy_booking_status_id('confirmed');

  -- Only occupy dates when pending/confirmed (same as bookings_no_overlap).
  IF NEW.status_id IS DISTINCT FROM v_pending
     AND NEW.status_id IS DISTINCT FROM v_confirmed THEN
    RETURN NEW;
  END IF;

  -- Let bookings_dates_chk / NOT NULL report invalid ranges — don't map them
  -- to U0004 / DB_DATES_UNAVAILABLE via fail-closed site_dates_blocked (#86).
  IF NEW.check_in IS NULL
     OR NEW.check_out IS NULL
     OR NEW.check_out <= NEW.check_in THEN
    RETURN NEW;
  END IF;

  PERFORM public._campy_lock_site_availability(NEW.site_id);

  IF public.site_dates_blocked(NEW.site_id, NEW.check_in, NEW.check_out) THEN
    RAISE EXCEPTION
      'bookings conflict with site_availability_blocks (site_dates_blocked)'
      USING ERRCODE = 'U0004',
            HINT = 'Choose dates that are not owner-blocked.';
  END IF;

  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION bookings_refuse_blocked_dates(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.bookings_refuse_blocked_dates() IS 'BEFORE INSERT/UPDATE on bookings: pending/confirmed stays cannot overlap site_availability_blocks (U0004 → DB_DATES_UNAVAILABLE). Skips invalid date ranges so bookings_dates_chk can raise. Locks site first (#86). D5 still should call site_dates_blocked for a clear pre-check; this closes the race under READ COMMITTED (Supabase default — do not raise isolation in the RPC).';


--
-- Name: bookings_require_live_guest(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.bookings_require_live_guest() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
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


--
-- Name: FUNCTION bookings_require_live_guest(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.bookings_require_live_guest() IS 'BEFORE INSERT or real user_id change on bookings: require live guest (#80/#81). Missing profile → FK 23503; soft-deleted → U0001 (app: DB_ACCOUNT_DELETED). FOR SHARE vs anonymize. Skips no-op UPDATE OF user_id.';


--
-- Name: campground_currency_lock_reason(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.campground_currency_lock_reason(p_campground_id uuid) RETURNS text
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'platform_admin required'
      USING ERRCODE = '42501';
  END IF;

  RETURN private.campground_currency_lock_reason(p_campground_id);
END;
$$;


--
-- Name: FUNCTION campground_currency_lock_reason(p_campground_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.campground_currency_lock_reason(p_campground_id uuid) IS 'Admin edit probe for listing-currency lock. SECURITY DEFINER + is_platform_admin() gate; EXECUTE for authenticated only (service_role: use private.campground_currency_lock_reason) (#52).';


--
-- Name: campground_has_matching_site(uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.campground_has_matching_site(p_campground_id uuid, p_amps_filter smallint[], p_required_codes text[], p_driveway_filter text, p_min_rig numeric, p_stay_kind text, p_site_types text[] DEFAULT ARRAY[]::text[], p_max_price numeric DEFAULT NULL::numeric, p_check_in date DEFAULT NULL::date, p_check_out date DEFAULT NULL::date, p_guests integer DEFAULT NULL::integer) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT public.campground_matching_site_min_price(
    p_campground_id,
    p_amps_filter,
    p_required_codes,
    p_driveway_filter,
    p_min_rig,
    p_stay_kind,
    p_site_types,
    p_max_price,
    p_check_in,
    p_check_out,
    p_guests
  ) IS NOT NULL;
$$;


--
-- Name: campground_matching_site_min_price(uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.campground_matching_site_min_price(p_campground_id uuid, p_amps_filter smallint[], p_required_codes text[], p_driveway_filter text, p_min_rig numeric, p_stay_kind text, p_site_types text[] DEFAULT ARRAY[]::text[], p_max_price numeric DEFAULT NULL::numeric, p_check_in date DEFAULT NULL::date, p_check_out date DEFAULT NULL::date, p_guests integer DEFAULT NULL::integer) RETURNS numeric
    LANGUAGE sql STABLE
    AS $$
  SELECT min(priced.effective)
  FROM (
    SELECT
      public.site_effective_nightly_price(
        s.price_per_night_base,
        s.pricing_rules,
        p_check_in,
        p_check_out,
        p_guests
      ) AS effective
    FROM public.sites AS s
    JOIN public.site_types AS st ON st.id = s.site_type_id
    WHERE s.campground_id = p_campground_id
      AND (
        cardinality(p_amps_filter) = 0
        OR (
          (0 = ANY (p_amps_filter) AND cardinality(s.electricity_amps) = 0)
          OR (
            s.electricity_amps
            && array_remove(p_amps_filter, 0::smallint)
          )
        )
      )
      AND (
        cardinality(p_required_codes) = 0
        OR (
          SELECT count(DISTINCT am.code)
          FROM public.site_amenities AS sa
          JOIN public.amenities AS am ON am.id = sa.amenity_id
          WHERE sa.site_id = s.id
            AND am.code = ANY (p_required_codes)
        ) = cardinality(p_required_codes)
      )
      AND (
        p_driveway_filter IS NULL
        OR s.driveway_type = p_driveway_filter
      )
      AND (
        p_min_rig IS NULL
        OR (
          s.max_rig_length IS NOT NULL
          AND s.max_rig_length >= p_min_rig
        )
      )
      AND (
        p_stay_kind IS NULL
        OR (
          p_stay_kind = 'lodging'
          AND st.is_lodging
        )
        OR (
          p_stay_kind = 'camping'
          AND NOT st.is_lodging
        )
      )
      AND (
        p_site_types IS NOT NULL
        AND (
          cardinality(p_site_types) = 0
          OR st.code = ANY (p_site_types)
        )
      )
      AND (
        p_guests IS NULL
        OR s.max_guests >= p_guests
      )
      AND (
        p_check_in IS NULL
        OR p_check_out IS NULL
        OR (
          (p_check_out - p_check_in)
            >= GREATEST(coalesce(s.min_stay_nights, 1), 1)
          AND search_private.site_stay_is_free(s.id, p_check_in, p_check_out)
        )
      )
  ) AS priced
  WHERE priced.effective IS NOT NULL
    AND (
      p_max_price IS NULL
      OR priced.effective <= p_max_price
    );
$$;


--
-- Name: FUNCTION campground_matching_site_min_price(p_campground_id uuid, p_amps_filter smallint[], p_required_codes text[], p_driveway_filter text, p_min_rig numeric, p_stay_kind text, p_site_types text[], p_max_price numeric, p_check_in date, p_check_out date, p_guests integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.campground_matching_site_min_price(p_campground_id uuid, p_amps_filter smallint[], p_required_codes text[], p_driveway_filter text, p_min_rig numeric, p_stay_kind text, p_site_types text[], p_max_price numeric, p_check_in date, p_check_out date, p_guests integer) IS 'MIN effective nightly over matching sites. Attribute/availability/capacity filters first, then price. When p_guests set: max_guests >= p_guests (A25). Dated: weekend/season/per-person avg; undated: base (+ per-person when p_guests set). SECURITY INVOKER.';


--
-- Name: campground_review_flags_before_insert(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.campground_review_flags_before_insert() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_review public.campground_reviews%ROWTYPE;
  v_recent integer;
  v_trusted boolean := (
    nullif(current_setting('campy.review_moderate', true), '') = '1'
  );
BEGIN
  IF NOT public._campy_write_caller_allowed() THEN
    RAISE EXCEPTION 'campground_review_flags not allowed'
      USING ERRCODE = '42501';
  END IF;

  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'campground_review_flags require authenticated user'
      USING ERRCODE = '42501';
  END IF;

  IF NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'campground_review_flags account deleted'
      USING ERRCODE = 'U0001';
  END IF;

  NEW.reporter_id := v_uid;
  NEW.created_at := now();
  IF NEW.status IS NULL OR NOT v_trusted THEN
    NEW.status := 'open';
  END IF;

  IF NEW.reason IS NOT NULL THEN
    NEW.reason := replace(NEW.reason, E'\r\n', E'\n');
    NEW.reason := replace(NEW.reason, E'\r', E'\n');
    NEW.reason := NULLIF(btrim(NEW.reason, E' \n\t'), '');
  END IF;

  IF NEW.reason IS NULL THEN
    RAISE EXCEPTION 'campground_review_flags reason required'
      USING ERRCODE = '23502';
  END IF;

  -- Trusted path: set_campground_review_hidden owner-hide audit (review may
  -- already be hidden). Skip guest not_flaggable / rate limit, but still
  -- require can_moderate (same hardening as reviews before_write GUC path).
  IF v_trusted THEN
    SELECT *
      INTO v_review
    FROM public.campground_reviews AS r
    WHERE r.id = NEW.review_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'campground_review_flags review not flaggable'
        USING ERRCODE = 'U0005',
              DETAIL = 'not_flaggable';
    END IF;

    IF NOT public.can_moderate_campground_reviews(v_review.campground_id) THEN
      RAISE EXCEPTION 'campground_review_flags permission denied'
        USING ERRCODE = '42501';
    END IF;

    -- Force audit source: DEFAULT 'report' is already applied before this
    -- trigger, so COALESCE(NEW.source, ...) never helps (#119 review).
    NEW.source := 'owner_hide_audit';

    NEW.is_owner_flag := COALESCE(
      NEW.is_owner_flag,
      public.is_campground_park_owner(v_review.campground_id)
    );
    RETURN NEW;
  END IF;

  -- Guest/owner report path: force source=report (ignore client).
  NEW.source := 'report';

  SELECT *
    INTO v_review
  FROM public.campground_reviews AS r
  WHERE r.id = NEW.review_id;

  -- Unified DETAIL so callers cannot distinguish missing vs hidden vs self.
  IF NOT FOUND
     OR v_review.user_id = v_uid
     OR v_review.hidden_at IS NOT NULL
     OR NOT v_review.booking_confirmed THEN
    RAISE EXCEPTION 'campground_review_flags review not flaggable'
      USING ERRCODE = 'U0005',
            DETAIL = 'not_flaggable';
  END IF;

  NEW.is_owner_flag := public.is_campground_park_owner(v_review.campground_id);

  PERFORM pg_advisory_xact_lock(
    hashtext('campy_review_flag:' || v_uid::text)
  );

  SELECT COUNT(*)::integer
    INTO v_recent
  FROM public.campground_review_flags AS f
  WHERE f.reporter_id = v_uid
    AND f.source = 'report'
    AND f.created_at > (now() - interval '1 hour');

  IF v_recent >= 10 THEN
    RAISE EXCEPTION 'campground_review_flags rate limited'
      USING ERRCODE = 'U0006',
            DETAIL = 'flag_rate_limited';
  END IF;

  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION campground_review_flags_before_insert(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.campground_review_flags_before_insert() IS 'Stamp reporter/source/is_owner_flag/open; require _campy_write_caller_allowed; unified not_flaggable; advisory-locked 10/hour rate on source=report. When campy.review_moderate=1 (owner-hide audit), skip guest gates but require can_moderate and FORCE source=owner_hide_audit (#103/#117/#119).';


--
-- Name: campground_reviews_before_write(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.campground_reviews_before_write() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid uuid;
  v_confirmed_id integer;
  v_booking public.bookings%ROWTYPE;
  v_site_campground uuid;
  v_profile_name text;
  v_first text;
  v_today date := (timezone('utc', now()))::date;
  v_trusted boolean := public._campy_is_trusted_profile_writer();
  v_admin boolean := public.is_platform_admin();
  v_moderate boolean :=
    current_setting('campy.review_moderate', true) IS NOT DISTINCT FROM '1';
  v_owner_reply boolean :=
    current_setting('campy.review_owner_reply', true) IS NOT DISTINCT FROM '1';
BEGIN
  v_uid := (SELECT auth.uid());
  v_confirmed_id := public._campy_booking_status_id('confirmed');

  IF TG_OP = 'INSERT' THEN
    IF v_uid IS NULL THEN
      RAISE EXCEPTION 'campground_reviews require authenticated user'
        USING ERRCODE = '42501';
    END IF;

    NEW.user_id := v_uid;
    NEW.created_at := now();
    NEW.updated_at := now();
    NEW.edited_at := NULL;
    NEW.hidden_at := NULL;
    NEW.hidden_by := NULL;
    NEW.hidden_reason := NULL;
    NEW.hidden_by_role := NULL;
    NEW.elevated_unhide_at := NULL;
    NEW.owner_reply := NULL;
    NEW.owner_replied_at := NULL;
    NEW.owner_replied_by := NULL;
    NEW.booking_confirmed := true;

    SELECT *
      INTO v_booking
    FROM public.bookings AS b
    WHERE b.id = NEW.booking_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'campground_reviews booking not found'
        USING ERRCODE = 'U0005',
              DETAIL = 'booking_missing';
    END IF;

    IF v_booking.user_id IS DISTINCT FROM v_uid THEN
      RAISE EXCEPTION 'campground_reviews booking not owned'
        USING ERRCODE = 'U0005',
              DETAIL = 'not_owner';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.profiles AS p
      WHERE p.id = v_uid
        AND p.deleted_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'campground_reviews account deleted'
        USING ERRCODE = 'U0001';
    END IF;

    IF v_booking.status_id IS DISTINCT FROM v_confirmed_id THEN
      RAISE EXCEPTION 'campground_reviews booking not confirmed'
        USING ERRCODE = 'U0005',
              DETAIL = 'not_confirmed';
    END IF;

    IF v_booking.check_out >= v_today THEN
      RAISE EXCEPTION 'campground_reviews stay not ended'
        USING ERRCODE = 'U0005',
              DETAIL = 'stay_not_ended';
    END IF;

    SELECT s.campground_id
      INTO v_site_campground
    FROM public.sites AS s
    WHERE s.id = v_booking.site_id;

    IF v_site_campground IS NULL THEN
      RAISE EXCEPTION 'campground_reviews site missing'
        USING ERRCODE = 'U0005',
              DETAIL = 'site_missing';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.campgrounds AS c
      WHERE c.id = v_site_campground
        AND c.owner_id = v_uid
    ) THEN
      RAISE EXCEPTION 'campground_reviews owner cannot review own park'
        USING ERRCODE = 'U0005',
              DETAIL = 'owner_self_review';
    END IF;

    NEW.campground_id := v_site_campground;

    SELECT NULLIF(btrim(p.full_name), '')
      INTO v_profile_name
    FROM public.profiles AS p
    WHERE p.id = v_uid;

    IF v_profile_name IS NULL THEN
      NEW.author_display_name := NULL;
    ELSE
      v_first := split_part(v_profile_name, ' ', 1);
      IF char_length(v_first) > 120 THEN
        v_first := left(v_first, 120);
      END IF;
      NEW.author_display_name := NULLIF(btrim(v_first), '');
    END IF;

    IF NEW.body IS NOT NULL THEN
      NEW.body := replace(NEW.body, E'\r\n', E'\n');
      NEW.body := replace(NEW.body, E'\r', E'\n');
      NEW.body := NULLIF(btrim(NEW.body, E' \n\t'), '');
    END IF;

    RETURN NEW;
  END IF;

  -- UPDATE
  NEW.id := OLD.id;
  NEW.booking_id := OLD.booking_id;
  NEW.user_id := OLD.user_id;
  NEW.campground_id := OLD.campground_id;
  NEW.created_at := OLD.created_at;
  NEW.updated_at := now();
  NEW.edited_at := OLD.edited_at;

  IF NEW.rating IS DISTINCT FROM OLD.rating
     OR NEW.body IS DISTINCT FROM OLD.body
     OR NEW.hidden_at IS DISTINCT FROM OLD.hidden_at
     OR NEW.hidden_by IS DISTINCT FROM OLD.hidden_by
     OR NEW.hidden_reason IS DISTINCT FROM OLD.hidden_reason
     OR NEW.hidden_by_role IS DISTINCT FROM OLD.hidden_by_role
     OR NEW.elevated_unhide_at IS DISTINCT FROM OLD.elevated_unhide_at
     OR NEW.author_display_name IS DISTINCT FROM OLD.author_display_name
     OR NEW.owner_reply IS DISTINCT FROM OLD.owner_reply
     OR NEW.owner_replied_at IS DISTINCT FROM OLD.owner_replied_at
     OR NEW.owner_replied_by IS DISTINCT FROM OLD.owner_replied_by THEN
    NEW.booking_confirmed := OLD.booking_confirmed;
  END IF;

  IF NOT v_trusted AND NOT v_admin THEN
    NEW.author_display_name := OLD.author_display_name;
  END IF;

  -- Hide: park moderator. Reply: park owner only (admin reply-as-park deferred).
  IF v_moderate
     AND NOT v_trusted
     AND NOT public.can_moderate_campground_reviews(OLD.campground_id) THEN
    RAISE EXCEPTION 'campground_reviews moderate permission denied'
      USING ERRCODE = '42501';
  END IF;

  IF v_owner_reply
     AND NOT v_trusted
     AND NOT public.is_campground_park_owner(OLD.campground_id) THEN
    RAISE EXCEPTION 'campground_reviews owner_reply permission denied'
      USING ERRCODE = '42501';
  END IF;

  -- Freeze hide cols unless moderate GUC (also covers owner_reply path).
  IF NOT v_trusted AND NOT v_moderate THEN
    NEW.hidden_at := OLD.hidden_at;
    NEW.hidden_by := OLD.hidden_by;
    NEW.hidden_reason := OLD.hidden_reason;
    NEW.hidden_by_role := OLD.hidden_by_role;
    NEW.elevated_unhide_at := OLD.elevated_unhide_at;
  END IF;

  -- Freeze reply cols unless owner_reply GUC (also covers moderate path).
  IF NOT v_trusted AND NOT v_owner_reply THEN
    NEW.owner_reply := OLD.owner_reply;
    NEW.owner_replied_at := OLD.owner_replied_at;
    NEW.owner_replied_by := OLD.owner_replied_by;
  END IF;

  IF (v_moderate OR v_owner_reply) AND NOT v_trusted THEN
    NEW.rating := OLD.rating;
    NEW.body := OLD.body;
    NEW.author_display_name := OLD.author_display_name;
    NEW.edited_at := OLD.edited_at;
  END IF;

  IF v_admin
     AND NOT v_trusted
     AND NOT v_moderate
     AND NOT v_owner_reply
     AND (v_uid IS DISTINCT FROM OLD.user_id) THEN
    NEW.rating := OLD.rating;
    NEW.body := OLD.body;
  END IF;

  IF NOT v_trusted
     AND NOT (
       NEW.rating IS NOT DISTINCT FROM OLD.rating
       AND NEW.body IS NOT DISTINCT FROM OLD.body
       AND NEW.hidden_at IS NOT DISTINCT FROM OLD.hidden_at
       AND NEW.hidden_by IS NOT DISTINCT FROM OLD.hidden_by
       AND NEW.hidden_reason IS NOT DISTINCT FROM OLD.hidden_reason
       AND NEW.hidden_by_role IS NOT DISTINCT FROM OLD.hidden_by_role
       AND NEW.elevated_unhide_at IS NOT DISTINCT FROM OLD.elevated_unhide_at
       AND NEW.author_display_name IS NOT DISTINCT FROM OLD.author_display_name
       AND NEW.owner_reply IS NOT DISTINCT FROM OLD.owner_reply
       AND NEW.owner_replied_at IS NOT DISTINCT FROM OLD.owner_replied_at
       AND NEW.owner_replied_by IS NOT DISTINCT FROM OLD.owner_replied_by
     )
     AND EXISTS (
       SELECT 1
       FROM public.profiles AS p
       WHERE p.id = OLD.user_id
         AND p.deleted_at IS NOT NULL
     )
     AND NOT v_admin
     AND NOT v_moderate
     AND NOT v_owner_reply THEN
    RAISE EXCEPTION 'campground_reviews account deleted'
      USING ERRCODE = 'U0001';
  END IF;

  IF NOT v_trusted
     AND NOT v_admin
     AND NOT v_moderate
     AND NOT v_owner_reply
     AND (
       NEW.rating IS DISTINCT FROM OLD.rating
       OR NEW.body IS DISTINCT FROM OLD.body
       OR NEW.hidden_at IS DISTINCT FROM OLD.hidden_at
       OR NEW.author_display_name IS DISTINCT FROM OLD.author_display_name
     ) THEN
    SELECT *
      INTO v_booking
    FROM public.bookings AS b
    WHERE b.id = OLD.booking_id;

    IF NOT FOUND OR v_booking.status_id IS DISTINCT FROM v_confirmed_id THEN
      RAISE EXCEPTION 'campground_reviews booking not confirmed'
        USING ERRCODE = 'U0005',
              DETAIL = 'not_confirmed';
    END IF;
  END IF;

  IF NEW.body IS NOT NULL THEN
    NEW.body := replace(NEW.body, E'\r\n', E'\n');
    NEW.body := replace(NEW.body, E'\r', E'\n');
    NEW.body := NULLIF(btrim(NEW.body, E' \n\t'), '');
  END IF;

  IF NEW.hidden_reason IS NOT NULL THEN
    NEW.hidden_reason := replace(NEW.hidden_reason, E'\r\n', E'\n');
    NEW.hidden_reason := replace(NEW.hidden_reason, E'\r', E'\n');
    NEW.hidden_reason := NULLIF(btrim(NEW.hidden_reason, E' \n\t'), '');
  END IF;

  IF NEW.owner_reply IS NOT NULL THEN
    NEW.owner_reply := public._campy_normalize_owner_reply(NEW.owner_reply);
  END IF;

  -- Stamp / clear replied_at + replied_by with the reply text.
  IF v_owner_reply AND NOT v_trusted THEN
    IF NEW.owner_reply IS NULL THEN
      NEW.owner_replied_at := NULL;
      NEW.owner_replied_by := NULL;
    ELSIF NEW.owner_reply IS DISTINCT FROM OLD.owner_reply THEN
      NEW.owner_replied_at := now();
      NEW.owner_replied_by := v_uid;
    ELSE
      NEW.owner_replied_at := OLD.owner_replied_at;
      NEW.owner_replied_by := COALESCE(OLD.owner_replied_by, v_uid);
    END IF;
  END IF;

  IF NOT v_trusted
     AND NOT v_moderate
     AND NOT v_owner_reply
     AND v_uid IS NOT DISTINCT FROM OLD.user_id
     AND (
       NEW.rating IS DISTINCT FROM OLD.rating
       OR NEW.body IS DISTINCT FROM OLD.body
     ) THEN
    NEW.edited_at := now();
    -- Guest content edit supersedes elevated-unhide approval (Hugo L2.4a).
    NEW.elevated_unhide_at := NULL;
  END IF;

  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION campground_reviews_before_write(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.campground_reviews_before_write() IS 'INSERT eligibility + UPDATE freeze. Hide cols (incl. hidden_by_role, elevated_unhide_at) via campy.review_moderate; owner_reply via campy.review_owner_reply. Guest rating/body edit (row owner, not trusted, not moderate/owner_reply GUC) clears elevated_unhide_at — any distinct normalized rating/body, not a material-diff check (Hugo L2.4a). Park-owner-only reply; freeze owner_replied_by (#103/#115/#118/#103d/L2.4a).';


--
-- Name: campground_reviews_can_hide(uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.campground_reviews_can_hide(p_review_ids uuid[]) RETURNS TABLE(review_id uuid, can_hide boolean)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_elevated boolean;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RETURN;
  END IF;

  IF p_review_ids IS NULL OR cardinality(p_review_ids) = 0 THEN
    RETURN;
  END IF;

  -- Cap batch size — keep in sync with TS CAMPGROUND_REVIEWS_RPC_LIMIT_MAX
  -- (PAGE_LIMIT + 1 = 51). Same bound as campground_reviews_moderation_caps.
  IF cardinality(p_review_ids) > 51 THEN
    RAISE EXCEPTION 'campground_reviews_can_hide p_review_ids too long'
      USING ERRCODE = '22023';
  END IF;

  v_elevated := public.is_support_admin();

  RETURN QUERY
  SELECT
    r.id AS review_id,
    (
      NOT public._campy_owner_hide_blocked(r.elevated_unhide_at, v_elevated)
    ) AS can_hide
  FROM public.campground_reviews AS r
  WHERE r.id = ANY (p_review_ids)
    AND r.hidden_at IS NULL
    AND public.can_moderate_campground_reviews(r.campground_id);
END;
$$;


--
-- Name: FUNCTION campground_reviews_can_hide(p_review_ids uuid[]); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.campground_reviews_can_hide(p_review_ids uuid[]) IS 'Moderator pre-signal: whether each visible review is not blocked by the elevated-approval / keep-visible stamp (#103/#126/#127). Uses shared _campy_owner_hide_blocked (same gate as set_campground_review_hidden). Only returns visible rows the caller may moderate (no existence leak). Does not check hide_rate_limited (submit RPC remains authoritative). Prefer campground_reviews_moderation_caps for new callers. Does not expose elevated_unhide_at. Empty when unauthenticated.';


--
-- Name: campground_reviews_can_unhide(uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.campground_reviews_can_unhide(p_review_ids uuid[]) RETURNS TABLE(review_id uuid, can_unhide boolean)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_elevated boolean;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RETURN;
  END IF;

  IF p_review_ids IS NULL OR cardinality(p_review_ids) = 0 THEN
    RETURN;
  END IF;

  -- Cap batch size (matches first-page review list upper bound).
  IF cardinality(p_review_ids) > 51 THEN
    RAISE EXCEPTION 'campground_reviews_can_unhide p_review_ids too long'
      USING ERRCODE = '22023';
  END IF;

  v_elevated := public.is_support_admin();

  RETURN QUERY
  SELECT
    r.id AS review_id,
    (
      v_elevated
      OR (
        r.hidden_by IS NOT DISTINCT FROM v_uid
        AND r.hidden_by_role IS NOT DISTINCT FROM 'owner'
      )
    ) AS can_unhide
  FROM public.campground_reviews AS r
  WHERE r.id = ANY (p_review_ids)
    AND r.hidden_at IS NOT NULL
    AND public.can_moderate_campground_reviews(r.campground_id);
END;
$$;


--
-- Name: FUNCTION campground_reviews_can_unhide(p_review_ids uuid[]); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.campground_reviews_can_unhide(p_review_ids uuid[]) IS 'For moderators: whether the caller may unhide each review (#115/#103d/#124). Only returns hidden rows the caller may moderate (no existence leak). Elevated (is_support_admin) → any; owner → only own hides stamped hidden_by_role=owner and hidden_by = caller (uid-based V1; not elevated / demoted-admin). Does not expose hidden_by. Empty when unauthenticated.';


--
-- Name: campground_reviews_moderation_caps(uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.campground_reviews_moderation_caps(p_review_ids uuid[]) RETURNS TABLE(review_id uuid, can_hide boolean, can_unhide boolean)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_elevated boolean;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RETURN;
  END IF;

  IF p_review_ids IS NULL OR cardinality(p_review_ids) = 0 THEN
    RETURN;
  END IF;

  -- Cap batch size — keep in sync with TS CAMPGROUND_REVIEWS_RPC_LIMIT_MAX
  -- (PAGE_LIMIT + 1 = 51). Single bound for both caps.
  IF cardinality(p_review_ids) > 51 THEN
    RAISE EXCEPTION 'campground_reviews_moderation_caps p_review_ids too long'
      USING ERRCODE = '22023';
  END IF;

  v_elevated := public.is_support_admin();

  RETURN QUERY
  SELECT
    r.id AS review_id,
    (
      r.hidden_at IS NULL
      AND NOT public._campy_owner_hide_blocked(r.elevated_unhide_at, v_elevated)
    ) AS can_hide,
    (
      r.hidden_at IS NOT NULL
      AND (
        v_elevated
        OR (
          r.hidden_by IS NOT DISTINCT FROM v_uid
          AND r.hidden_by_role IS NOT DISTINCT FROM 'owner'
        )
      )
    ) AS can_unhide
  FROM public.campground_reviews AS r
  WHERE r.id = ANY (p_review_ids)
    AND public.can_moderate_campground_reviews(r.campground_id);
END;
$$;


--
-- Name: FUNCTION campground_reviews_moderation_caps(p_review_ids uuid[]); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.campground_reviews_moderation_caps(p_review_ids uuid[]) IS 'Moderator pre-signal: can_hide + can_unhide in one pass (#103/#127). Only returns rows the caller may moderate (no existence leak). can_hide: elevated-approval / keep-visible stamp only (via _campy_owner_hide_blocked); does not check hide_rate_limited. can_unhide: elevated → any; owner → own hides stamped hidden_by_role=owner. Single CAMPGROUND_REVIEWS_RPC_LIMIT_MAX (=51) batch cap. Empty when unauthenticated. Does not expose hidden_by / elevated_unhide_at.';


--
-- Name: campground_reviews_sync_booking_confirmed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.campground_reviews_sync_booking_confirmed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_confirmed_id integer;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status_id IS NOT DISTINCT FROM OLD.status_id THEN
    RETURN NEW;
  END IF;

  v_confirmed_id := public._campy_booking_status_id('confirmed');

  UPDATE public.campground_reviews AS r
  SET
    booking_confirmed = (NEW.status_id IS NOT DISTINCT FROM v_confirmed_id),
    updated_at = now()
  WHERE r.booking_id = NEW.id
    AND r.booking_confirmed IS DISTINCT FROM
      (NEW.status_id IS NOT DISTINCT FROM v_confirmed_id);

  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION campground_reviews_sync_booking_confirmed(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.campground_reviews_sync_booking_confirmed() IS 'AFTER UPDATE OF status_id ON bookings: keep campground_reviews.booking_confirmed in sync (#102 round 2). SECURITY DEFINER.';


--
-- Name: campground_search_prepare(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.campground_search_prepare() RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  -- Required by public.campground_text_matches <% operator (default GUC is 0.6).
  PERFORM set_config('pg_trgm.word_similarity_threshold', '0.45', true);
END;
$$;


--
-- Name: FUNCTION campground_search_prepare(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.campground_search_prepare() IS 'VOLATILE: SET LOCAL pg_trgm.word_similarity_threshold=0.45 for campground_text_matches <% (#24/#39).';


--
-- Name: campground_text_matches(text, text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.campground_text_matches(p_name text, p_city text, p_province text, p_q_pat text, p_q_raw text) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT
    p_q_pat IS NULL
    OR public.immutable_unaccent(p_name)
         ILIKE '%' || public.immutable_unaccent(p_q_pat) || '%' ESCAPE '\'
    OR (
      p_city IS NOT NULL
      AND public.immutable_unaccent(p_city)
           ILIKE '%' || public.immutable_unaccent(p_q_pat) || '%' ESCAPE '\'
    )
    OR (
      p_province IS NOT NULL
      AND public.immutable_unaccent(p_province)
           ILIKE '%' || public.immutable_unaccent(p_q_pat) || '%' ESCAPE '\'
    )
    OR (
      p_q_raw IS NOT NULL
      AND char_length(p_q_raw) >= 4
      AND (
        public.immutable_unaccent(p_q_raw)
          OPERATOR(extensions.<%) public.immutable_unaccent(p_name)
        OR (
          p_city IS NOT NULL
          AND public.immutable_unaccent(p_q_raw)
            OPERATOR(extensions.<%) public.immutable_unaccent(p_city)
        )
      )
    );
$$;


--
-- Name: FUNCTION campground_text_matches(p_name text, p_city text, p_province text, p_q_pat text, p_q_raw text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.campground_text_matches(p_name text, p_city text, p_province text, p_q_pat text, p_q_raw text) IS 'Guest text match (inlineable): unaccent ILIKE on indexed exprs; <% typo path. Callers MUST run public.campground_search_prepare() first so word_similarity_threshold=0.45 (#24/#39).';


--
-- Name: campgrounds_enforce_commission_value(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.campgrounds_enforce_commission_value() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  type_name text;
BEGIN
  IF NEW.commission_type_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT ct.name
  INTO type_name
  FROM public.commission_types AS ct
  WHERE ct.id = NEW.commission_type_id;

  IF type_name IS NULL THEN
    RAISE EXCEPTION
      'campgrounds_commission_type_missing: commission_type_id % not found',
      NEW.commission_type_id
      USING ERRCODE = 'foreign_key_violation',
            DETAIL = 'commission_type_missing';
  END IF;

  IF type_name = 'percent' AND NEW.commission_value > 100 THEN
    RAISE EXCEPTION
      'campgrounds_commission_percent_max: commission_value % exceeds 100 for percent type',
      NEW.commission_value
      USING ERRCODE = 'check_violation',
            DETAIL = 'commission_percent_max';
  END IF;

  -- Explicit fixed cap (matches COMMISSION_FIXED_MAX). Do not rely only on
  -- numeric(8,2); widening the column must keep this branch in sync.
  IF type_name = 'fixed' AND NEW.commission_value > 999999.99 THEN
    RAISE EXCEPTION
      'campgrounds_commission_fixed_max: commission_value % exceeds 999999.99 for fixed type',
      NEW.commission_value
      USING ERRCODE = 'check_violation',
            DETAIL = 'commission_fixed_max';
  END IF;

  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION campgrounds_enforce_commission_value(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.campgrounds_enforce_commission_value() IS 'BEFORE INSERT/UPDATE: percent <= 100, fixed <= 999999.99 (#61/#62). SECURITY DEFINER; DETAIL markers for PostgREST. Matches COMMISSION_PERCENT_MAX / COMMISSION_FIXED_MAX. At commission_value numeric(8,2), values above 999999.99 fail as 22003 during type conversion before this fixed branch runs — the branch is for future column widening; map 22003 in mapCampgroundWriteError. Postgres silently rounds extra fraction digits (e.g. 12.345 → 12.35); the app rejects them in normalizeCommissionInput.';


--
-- Name: can_moderate_campground_reviews(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.can_moderate_campground_reviews(p_campground_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT
    p_campground_id IS NOT NULL
    AND (SELECT auth.uid()) IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.profiles AS p
      INNER JOIN public.user_roles AS r ON r.id = p.role_id
      WHERE p.id = (SELECT auth.uid())
        AND p.deleted_at IS NULL
        AND (
          r.code IN ('admin', 'platform_admin')
          OR EXISTS (
            SELECT 1
            FROM public.campgrounds AS c
            WHERE c.id = p_campground_id
              AND c.owner_id = p.id
          )
        )
    );
$$;


--
-- Name: FUNCTION can_moderate_campground_reviews(p_campground_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.can_moderate_campground_reviews(p_campground_id uuid) IS 'Park owner (campgrounds.owner_id) OR role admin/platform_admin with live profile (#103/#115). Role admin is global (any park) — intentional Phase E parity with platform park-ops support; not per-park staff.';


--
-- Name: cancel_expired_booking_holds(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cancel_expired_booking_holds(p_limit integer DEFAULT 500) RETURNS integer
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_pending integer;
  v_cancelled integer;
  v_limit integer;
  v_cancelled_count integer;
BEGIN
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 500), 1), 5000);

  SELECT public._campy_booking_status_id('pending') INTO v_pending;
  SELECT public._campy_booking_status_id('cancelled') INTO v_cancelled;

  IF v_pending IS NULL OR v_cancelled IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing pending/cancelled'
      USING ERRCODE = 'P0001';
  END IF;

  WITH doomed AS (
    SELECT b.id
    FROM public.bookings AS b
    WHERE b.status_id = v_pending
      AND b.hold_expires_at IS NOT NULL
      AND b.hold_expires_at <= clock_timestamp()
    ORDER BY b.hold_expires_at ASC, b.id ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  ),
  updated AS (
    UPDATE public.bookings AS b
    SET
      status_id = v_cancelled,
      hold_expires_at = NULL,
      pending_since = NULL,
      updated_at = clock_timestamp()
    FROM doomed AS d
    WHERE b.id = d.id
    RETURNING b.id
  )
  SELECT COUNT(*)::integer INTO v_cancelled_count FROM updated;

  RETURN v_cancelled_count;
END;
$$;


--
-- Name: FUNCTION cancel_expired_booking_holds(p_limit integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.cancel_expired_booking_holds(p_limit integer) IS 'Cancel up to p_limit (1..5000, default 500) expired pending holds (hold_expires_at <= now()). Clears pending_since. service_role / cron only (#82). SKIP LOCKED so concurrent sweeps do not block.';


--
-- Name: cancel_pending_booking_hold(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cancel_pending_booking_hold(p_booking_id uuid) RETURNS TABLE(id uuid, user_id uuid, site_id uuid, check_in date, check_out date, nights integer, total_price numeric, status_id integer, status_name text, hold_expires_at timestamp with time zone, pending_since timestamp with time zone, created_at timestamp with time zone, updated_at timestamp with time zone, outcome text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_jwt uuid;
  v_pending integer;
  v_cancelled integer;
  v_row public.bookings%ROWTYPE;
  v_outcome text;
BEGIN
  IF NOT public._campy_write_caller_allowed() THEN
    RAISE EXCEPTION 'cancel_pending_booking_hold: caller not allowed'
      USING ERRCODE = '42501';
  END IF;

  IF p_booking_id IS NULL THEN
    RAISE EXCEPTION 'cancel_pending_booking_hold: booking id required'
      USING ERRCODE = '22023',
            DETAIL = 'invalid_args';
  END IF;

  v_jwt := (SELECT auth.uid());
  IF v_jwt IS NULL AND NOT public._campy_is_trusted_profile_writer() THEN
    RAISE EXCEPTION 'cancel_pending_booking_hold: auth required'
      USING ERRCODE = '42501';
  END IF;

  v_pending := public._campy_booking_status_id('pending');
  v_cancelled := public._campy_booking_status_id('cancelled');
  IF v_pending IS NULL OR v_cancelled IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing pending/cancelled'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT b.*
  INTO v_row
  FROM public.bookings AS b
  WHERE b.id = p_booking_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'cancel_pending_booking_hold: booking not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_jwt IS NOT NULL AND v_row.user_id IS DISTINCT FROM v_jwt THEN
    RAISE EXCEPTION 'cancel_pending_booking_hold: not booking owner'
      USING ERRCODE = '42501';
  END IF;

  IF NOT public._campy_profile_is_live(v_row.user_id) THEN
    RAISE EXCEPTION 'cancel_pending_booking_hold: guest profile soft-deleted'
      USING ERRCODE = 'U0001';
  END IF;

  IF v_row.status_id IS DISTINCT FROM v_pending THEN
    RAISE EXCEPTION 'cancel_pending_booking_hold: booking not pending'
      USING ERRCODE = '22023',
            DETAIL = 'not_pending';
  END IF;

  IF v_row.hold_expires_at IS NOT NULL
     AND v_row.hold_expires_at <= clock_timestamp() THEN
    v_outcome := 'hold_expired';
  ELSE
    v_outcome := 'cancelled_by_guest';
  END IF;

  UPDATE public.bookings AS b
  SET
    status_id = v_cancelled,
    hold_expires_at = NULL,
    updated_at = clock_timestamp()
  WHERE b.id = v_row.id
  RETURNING b.* INTO v_row;

  RETURN QUERY
  SELECT
    v_row.id,
    v_row.user_id,
    v_row.site_id,
    v_row.check_in,
    v_row.check_out,
    v_row.nights,
    v_row.total_price,
    v_row.status_id,
    'cancelled'::text,
    v_row.hold_expires_at,
    v_row.pending_since,
    v_row.created_at,
    v_row.updated_at,
    v_outcome;
END;
$$;


--
-- Name: FUNCTION cancel_pending_booking_hold(p_booking_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.cancel_pending_booking_hold(p_booking_id uuid) IS 'D5: guest releases own pending hold (Change dates). JWT owner or service_role. outcome cancelled_by_guest, or hold_expired when TTL already passed.';


--
-- Name: commission_types_refuse_name_rename(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.commission_types_refuse_name_rename() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  IF NEW.name IS NOT DISTINCT FROM OLD.name THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.campgrounds AS c
    WHERE c.commission_type_id = OLD.id
    LIMIT 1
  ) THEN
    RAISE EXCEPTION
      'commission_types_name_locked: cannot rename commission_types.id % while campgrounds reference it',
      OLD.id
      USING ERRCODE = 'check_violation',
            DETAIL = 'commission_types_name_locked';
  END IF;

  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION commission_types_refuse_name_rename(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.commission_types_refuse_name_rename() IS 'BEFORE UPDATE OF name: refuse rename when campgrounds reference the row (#62).';


--
-- Name: create_booking(uuid, date, date, uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_booking(p_site_id uuid, p_check_in date, p_check_out date, p_user_id uuid DEFAULT NULL::uuid, p_guests integer DEFAULT NULL::integer) RETURNS TABLE(id uuid, user_id uuid, site_id uuid, check_in date, check_out date, nights integer, total_price numeric, status_id integer, status_name text, hold_expires_at timestamp with time zone, pending_since timestamp with time zone, created_at timestamp with time zone, updated_at timestamp with time zone)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_jwt uuid;
  v_user uuid;
  v_pending integer;
  v_cancelled integer;
  v_price_per_night numeric(10, 2);
  v_pricing_rules jsonb;
  v_min_stay integer;
  v_max_guests integer;
  v_nights integer;
  v_total numeric(10, 2);
  v_commission numeric(8, 2);
  v_commission_type text;
  v_commission_value numeric(8, 2);
  v_campground_active boolean;
  v_row public.bookings%ROWTYPE;
  v_earliest date;
  v_guests integer;
BEGIN
  IF NOT public._campy_write_caller_allowed() THEN
    RAISE EXCEPTION 'create_booking: caller not allowed'
      USING ERRCODE = '42501';
  END IF;

  v_jwt := (SELECT auth.uid());
  IF v_jwt IS NOT NULL THEN
    IF p_user_id IS NOT NULL AND p_user_id IS DISTINCT FROM v_jwt THEN
      RAISE EXCEPTION 'create_booking: p_user_id must match auth.uid()'
        USING ERRCODE = '42501';
    END IF;
    v_user := v_jwt;
  ELSE
    IF p_user_id IS NULL THEN
      RAISE EXCEPTION 'create_booking: p_user_id required for trusted writers'
        USING ERRCODE = '22023',
              DETAIL = 'missing_user';
    END IF;
    v_user := p_user_id;
  END IF;

  IF NOT public._campy_profile_is_live(v_user) THEN
    RAISE EXCEPTION 'create_booking: guest profile soft-deleted'
      USING ERRCODE = 'U0001';
  END IF;

  IF p_site_id IS NULL
     OR p_check_in IS NULL
     OR p_check_out IS NULL
     OR p_check_out <= p_check_in THEN
    RAISE EXCEPTION 'create_booking: invalid site or dates'
      USING ERRCODE = '22023',
            DETAIL = 'invalid_dates';
  END IF;

  v_earliest := (timezone('utc', now()))::date - 1;
  IF p_check_in < v_earliest THEN
    RAISE EXCEPTION 'create_booking: check_in in the past'
      USING ERRCODE = '22023',
            DETAIL = 'in_past';
  END IF;

  v_nights := (p_check_out - p_check_in);
  IF v_nights < 1 THEN
    RAISE EXCEPTION 'create_booking: nights out of range'
      USING ERRCODE = '22023',
            DETAIL = 'range';
  END IF;
  IF v_nights > 90 THEN
    RAISE EXCEPTION 'create_booking: nights out of range'
      USING ERRCODE = '22023',
            DETAIL = 'too_long';
  END IF;

  -- Explicit party size must be in range. Do not coerce out-of-range to NULL
  -- (that would skip capacity). Omitted (NULL) → no capacity filter on book
  -- (MVP parity with search A23/A25: omitted guests → no capacity filter).
  IF p_guests IS NULL THEN
    v_guests := NULL;
  ELSIF p_guests >= public.guest_count_min()
     AND p_guests <= public.guest_count_max() THEN
    v_guests := p_guests;
  ELSE
    RAISE EXCEPTION 'create_booking: invalid guest count'
      USING ERRCODE = '22023',
            DETAIL = 'invalid_guests';
  END IF;

  PERFORM public._campy_lock_site_availability(p_site_id);

  v_pending := public._campy_booking_status_id('pending');
  v_cancelled := public._campy_booking_status_id('cancelled');
  IF v_pending IS NULL OR v_cancelled IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing pending/cancelled'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.bookings AS b
  SET
    status_id = v_cancelled,
    hold_expires_at = NULL,
    updated_at = clock_timestamp()
  WHERE b.site_id = p_site_id
    AND b.status_id = v_pending
    AND b.hold_expires_at IS NOT NULL
    AND b.hold_expires_at <= clock_timestamp()
    AND daterange(b.check_in, b.check_out, '[)')
        && daterange(p_check_in, p_check_out, '[)');

  IF public.site_dates_blocked(p_site_id, p_check_in, p_check_out) THEN
    RAISE EXCEPTION
      'create_booking: dates blocked (site_dates_blocked)'
      USING ERRCODE = 'U0004',
            HINT = 'Choose dates that are not owner-blocked.';
  END IF;

  SELECT
    s.price_per_night_base,
    s.pricing_rules,
    s.min_stay_nights,
    s.max_guests,
    c.active,
    ct.name,
    c.commission_value
  INTO
    v_price_per_night,
    v_pricing_rules,
    v_min_stay,
    v_max_guests,
    v_campground_active,
    v_commission_type,
    v_commission_value
  FROM public.sites AS s
  JOIN public.campgrounds AS c ON c.id = s.campground_id
  LEFT JOIN public.commission_types AS ct ON ct.id = c.commission_type_id
  WHERE s.id = p_site_id;

  IF NOT FOUND OR v_campground_active IS NOT TRUE THEN
    RAISE EXCEPTION 'create_booking: site not found or inactive park'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_price_per_night IS NULL OR v_price_per_night < 0 THEN
    RAISE EXCEPTION 'create_booking: site price missing'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_min_stay IS NULL OR v_nights < GREATEST(v_min_stay, 1) THEN
    RAISE EXCEPTION 'create_booking: below min stay'
      USING ERRCODE = '22023',
            DETAIL = 'below_min_stay';
  END IF;

  IF public.site_pricing_rules_has_per_person(
       coalesce(v_pricing_rules, '{}'::jsonb)
     )
     AND v_guests IS NULL THEN
    RAISE EXCEPTION 'create_booking: guests required for per-person pricing'
      USING ERRCODE = '22023',
            DETAIL = 'guests_required';
  END IF;

  -- Capacity only when guests provided (omit → no filter; MVP / search parity).
  IF v_guests IS NOT NULL AND v_guests > v_max_guests THEN
    RAISE EXCEPTION 'create_booking: exceeds site max guests'
      USING ERRCODE = '22023',
            DETAIL = 'over_capacity',
            HINT = v_max_guests::text;
  END IF;

  v_total := public.site_stay_total_price(
    v_price_per_night,
    coalesce(v_pricing_rules, '{}'::jsonb),
    p_check_in,
    p_check_out,
    v_guests
  );
  IF v_total IS NULL THEN
    RAISE EXCEPTION 'create_booking: could not price stay'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_commission_type = 'percent' THEN
    v_commission := LEAST(
      round(v_total * COALESCE(v_commission_value, 0) / 100.0, 2),
      999999.99
    );
  ELSIF v_commission_type = 'fixed' THEN
    v_commission := LEAST(COALESCE(v_commission_value, 0), v_total, 999999.99);
  ELSE
    v_commission := 0;
  END IF;

  INSERT INTO public.bookings AS b (
    user_id,
    site_id,
    check_in,
    check_out,
    total_price,
    status_id,
    commission_amount,
    guest_count
  )
  VALUES (
    v_user,
    p_site_id,
    p_check_in,
    p_check_out,
    v_total,
    v_pending,
    v_commission,
    v_guests
  )
  RETURNING b.* INTO v_row;

  RETURN QUERY
  SELECT
    v_row.id,
    v_row.user_id,
    v_row.site_id,
    v_row.check_in,
    v_row.check_out,
    v_row.nights,
    v_row.total_price,
    v_row.status_id,
    'pending'::text,
    v_row.hold_expires_at,
    v_row.pending_since,
    v_row.created_at,
    v_row.updated_at;
END;
$$;


--
-- Name: FUNCTION create_booking(p_site_id uuid, p_check_in date, p_check_out date, p_user_id uuid, p_guests integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.create_booking(p_site_id uuid, p_check_in date, p_check_out date, p_user_id uuid, p_guests integer) IS 'D5/A23/A25: pending hold. Out-of-range p_guests → DETAIL invalid_guests. Over capacity → DETAIL over_capacity, HINT = live max_guests. NULL p_guests skips capacity (MVP: same as search omit guests). Requires p_guests when pricing_rules have usable per-person.';


--
-- Name: current_user_role_code(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.current_user_role_code() RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT ur.code
  FROM public.profiles p
  JOIN public.user_roles ur ON p.role_id = ur.id
  WHERE p.id = auth.uid();
$$;


--
-- Name: dismiss_campground_review_flags(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.dismiss_campground_review_flags(p_review_id uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_hidden_at timestamptz;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'dismiss_campground_review_flags requires live authenticated user'
      USING ERRCODE = '42501';
  END IF;

  IF NOT public.is_support_admin() THEN
    RAISE EXCEPTION 'dismiss_campground_review_flags permission denied'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.hidden_at
    INTO v_hidden_at
  FROM public.campground_reviews AS r
  WHERE r.id = p_review_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'dismiss_campground_review_flags review not found'
      USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.campground_review_flags AS f
  SET status = 'dismissed'
  WHERE f.review_id = p_review_id
    AND f.status = 'open';

  -- Hugo L2.4a: keep-visible approval only when the review is public.
  -- Dismissing flags on an already-hidden row (e.g. owner_hide_audit) must
  -- not stamp — that is not "admin keeps it visible".
  IF v_hidden_at IS NULL THEN
    PERFORM set_config('campy.review_moderate', '1', true);
    UPDATE public.campground_reviews AS r
    SET
      elevated_unhide_at = now(),
      updated_at = now()
    WHERE r.id = p_review_id
      AND r.hidden_at IS NULL;
    PERFORM set_config('campy.review_moderate', '', true);
  END IF;

  RETURN p_review_id;
END;
$$;


--
-- Name: FUNCTION dismiss_campground_review_flags(p_review_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.dismiss_campground_review_flags(p_review_id uuid) IS 'Support admin (admin|platform_admin): open → dismissed for one review (L2.4 queue). Does not change hidden_at. When the review is visible (hidden_at IS NULL), stamps elevated_unhide_at (Hugo L2.4a keep-visible approval; same owner re-hide gate as elevated unhide). Hidden reviews: flags dismissed only — no stamp. No-op flags when none open.';


--
-- Name: electricity_amp_values(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.electricity_amp_values() RETURNS smallint[]
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    SET search_path TO ''
    AS $$
  SELECT ARRAY[15, 30, 50]::smallint[];
$$;


--
-- Name: FUNCTION electricity_amp_values(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.electricity_amp_values() IS 'Canonical allowed site electricity amps: 15 (15/20A tier), 30, 50. Keep in sync with lib/electricity-amps.ts ELECTRICITY_AMP_VALUES.';


--
-- Name: electricity_amps_valid(smallint[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.electricity_amps_valid(amps smallint[]) RETURNS boolean
    LANGUAGE sql IMMUTABLE STRICT
    SET search_path TO ''
    AS $$
  SELECT
    amps <@ public.electricity_amp_values()
    AND cardinality(amps) = (
      SELECT count(DISTINCT x)::int FROM unnest(amps) AS x
    );
$$;


--
-- Name: FUNCTION electricity_amps_valid(amps smallint[]); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.electricity_amps_valid(amps smallint[]) IS 'True when amps is a duplicate-free subset of electricity_amp_values() (15/30/50). Must stay EXECUTEable by roles that INSERT/UPDATE sites (CHECK constraint).';


--
-- Name: flag_campground_review(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.flag_campground_review(p_review_id uuid, p_reason text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_id uuid;
  v_status text;
BEGIN
  IF NOT public._campy_write_caller_allowed() THEN
    RAISE EXCEPTION 'flag_campground_review not allowed'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.campground_review_flags (review_id, reason, source)
  VALUES (p_review_id, p_reason, 'report')
  ON CONFLICT (review_id, reporter_id) WHERE (source = 'report') DO UPDATE
  SET
    status = 'open',
    reason = EXCLUDED.reason,
    is_owner_flag = EXCLUDED.is_owner_flag,
    created_at = now()
  WHERE public.campground_review_flags.status = 'dismissed'
    AND EXISTS (
      SELECT 1
      FROM public.campground_reviews AS r
      WHERE r.id = EXCLUDED.review_id
        AND r.edited_at IS NOT NULL
        AND r.edited_at > public.campground_review_flags.created_at
    )
  RETURNING id INTO v_id;

  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;

  SELECT f.id, f.status
    INTO v_id, v_status
  FROM public.campground_review_flags AS f
  WHERE f.review_id = p_review_id
    AND f.reporter_id = (SELECT auth.uid())
    AND f.source = 'report';

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'flag_campground_review failed'
      USING ERRCODE = 'P0001';
  END IF;

  -- Dismissed but review not edited since the flag → refuse (unified DETAIL).
  IF v_status = 'dismissed' THEN
    RAISE EXCEPTION 'flag_campground_review review not flaggable'
      USING ERRCODE = 'U0005',
            DETAIL = 'not_flaggable';
  END IF;

  -- open / actioned: treat as success (idempotent).
  RETURN v_id;
END;
$$;


--
-- Name: FUNCTION flag_campground_review(p_review_id uuid, p_reason text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.flag_campground_review(p_review_id uuid, p_reason text) IS 'Insert a review flag for the caller (#103/#115/#117). SECURITY DEFINER. ON CONFLICT (source=report) reopens dismissed only when campground_reviews.edited_at > flag.created_at (post-edit re-report), copying reason + is_owner_flag from EXCLUDED. Open/actioned return existing id; dismissed without a later edit raises not_flaggable. Does not touch owner_hide_audit rows.';


--
-- Name: normalize_listing_currency(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.normalize_listing_currency(code text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    SET search_path TO ''
    AS $$
  SELECT CASE
    WHEN code IS NULL THEN NULL
    WHEN upper(btrim(code)) IN ('CAD', 'USD', 'MXN') THEN upper(btrim(code))
    ELSE NULL
  END;
$$;


--
-- Name: FUNCTION normalize_listing_currency(code text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.normalize_listing_currency(code text) IS 'Listing currencies CAD/USD/MXN (#24/#51). NULL = missing/invalid. Keep in sync with lib/campground-price.ts GUEST_PRICE_CURRENCIES.';


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: campgrounds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.campgrounds (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    owner_id uuid NOT NULL,
    name text NOT NULL,
    description text,
    address text,
    city text,
    province text,
    country text,
    location public.geography(Point,4326) NOT NULL,
    website text,
    phone text,
    commission_type_id integer,
    commission_value numeric(8,2) DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    active boolean DEFAULT false NOT NULL,
    currency text DEFAULT 'CAD'::text NOT NULL,
    cover_photo text,
    CONSTRAINT campgrounds_commission_value_nonneg_chk CHECK (((commission_value >= (0)::numeric) AND (commission_value <> 'NaN'::numeric))),
    CONSTRAINT campgrounds_commission_value_null_type_chk CHECK (((commission_type_id IS NOT NULL) OR (commission_value = (0)::numeric))),
    CONSTRAINT campgrounds_currency_check CHECK ((NOT (public.normalize_listing_currency(currency) IS DISTINCT FROM currency)))
);


--
-- Name: COLUMN campgrounds.currency; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campgrounds.currency IS 'ISO 4217 listing currency for sites.price_per_night_base (CAD/USD/MXN via normalize_listing_currency). Guest maxPrice scopes to one currency — no FX. Price sort groups the preferred (or CAD) currency first, then sorts within each currency so LIMIT cannot hide other currencies.';


--
-- Name: COLUMN campgrounds.cover_photo; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campgrounds.cover_photo IS 'Public URL for park cover image (Supabase Storage park-media bucket). NULL = guest UI shows placeholder.';


--
-- Name: CONSTRAINT campgrounds_commission_value_nonneg_chk ON campgrounds; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON CONSTRAINT campgrounds_commission_value_nonneg_chk ON public.campgrounds IS 'commission_value must be finite and non-negative (rejects NaN; matches normalizeCommissionInput).';


--
-- Name: CONSTRAINT campgrounds_commission_value_null_type_chk ON campgrounds; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON CONSTRAINT campgrounds_commission_value_null_type_chk ON public.campgrounds IS 'When commission_type_id is null, commission_value must be 0 (matches normalizeCommissionInput).';


--
-- Name: commission_types; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.commission_types (
    id integer NOT NULL,
    name text NOT NULL,
    CONSTRAINT commission_types_name_chk CHECK ((name = ANY (ARRAY['percent'::text, 'fixed'::text])))
);


--
-- Name: TABLE commission_types; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.commission_types IS 'Lookup: percent | fixed. Seeded by 20261125181703; SELECT for authenticated (RLS further limits to owner/admin/platform_admin); anon has no table SELECT.';


--
-- Name: CONSTRAINT commission_types_name_chk ON commission_types; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON CONSTRAINT commission_types_name_chk ON public.commission_types IS 'Closed union: percent | fixed (matches COMMISSION_TYPE_NAMES / normalizeCommissionInput).';


--
-- Name: profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profiles (
    id uuid NOT NULL,
    role_id integer NOT NULL,
    full_name text,
    email text,
    default_rig_length numeric(4,1),
    preferred_site_type_id integer,
    notification_preferences jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    preferred_rig_unit text,
    deleted_at timestamp with time zone,
    email_booking_updates boolean DEFAULT true NOT NULL,
    CONSTRAINT profiles_default_rig_length_chk CHECK (((default_rig_length IS NULL) OR ((default_rig_length > (0)::numeric) AND (default_rig_length <= (200)::numeric)))),
    CONSTRAINT profiles_full_name_len_chk CHECK (((full_name IS NULL) OR ((full_name = btrim(full_name)) AND ((char_length(full_name) >= 1) AND (char_length(full_name) <= 120)) AND (full_name !~ '[[:cntrl:]]'::text) AND (full_name ~ '[^[:space:]​-‏‪-‮⁠﻿]'::text)))),
    CONSTRAINT profiles_preferred_rig_unit_chk CHECK (((preferred_rig_unit IS NULL) OR (preferred_rig_unit = ANY (ARRAY['ft'::text, 'm'::text]))))
);


--
-- Name: COLUMN profiles.default_rig_length; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.profiles.default_rig_length IS 'Default guest rig length in feet (canonical). Profile edit and future default search criteria use the same unit. Metres are display-only; convert at the app edge.';


--
-- Name: COLUMN profiles.notification_preferences; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.profiles.notification_preferences IS 'Legacy jsonb prefs bag. Guest writes moved to email_booking_updates (B6 #100). Not in authenticated UPDATE allow-list (classified as known_server_cols).';


--
-- Name: COLUMN profiles.preferred_rig_unit; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.profiles.preferred_rig_unit IS 'Guest preferred rig-length display unit: ft | m | NULL (unset → locale fallback in app). Does not change canonical feet storage.';


--
-- Name: COLUMN profiles.deleted_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.profiles.deleted_at IS 'Set by anonymize_profile_for_deletion (#80). NULL = active account. Hard-delete is not the erasure path when booking history must be kept.';


--
-- Name: COLUMN profiles.email_booking_updates; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.profiles.email_booking_updates IS 'Guest wants booking confirmation emails (B6). Default true; Edge Function skips send when false (skipped=email_pref_opt_out).';


--
-- Name: CONSTRAINT profiles_default_rig_length_chk ON profiles; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON CONSTRAINT profiles_default_rig_length_chk ON public.profiles IS 'Guest-editable default_rig_length in feet: NULL or (0, 200] (matches RIG_LENGTH_MAX_FT).';


--
-- Name: CONSTRAINT profiles_full_name_len_chk ON profiles; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON CONSTRAINT profiles_full_name_len_chk ON public.profiles IS 'Guest-editable full_name: NULL, or trimmed 1–120 chars with no controls and at least one visible non-space (matches FULL_NAME_MAX_LENGTH / normalizePersonName intent).';


--
-- Name: CONSTRAINT profiles_preferred_rig_unit_chk ON profiles; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON CONSTRAINT profiles_preferred_rig_unit_chk ON public.profiles IS 'Guest-editable preferred_rig_unit: NULL or ft|m.';


--
-- Name: v_campgrounds_admin; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.v_campgrounds_admin AS
 SELECT c.id,
    c.owner_id,
    p.full_name AS owner_full_name,
    p.email AS owner_email,
    c.name,
    c.description,
    c.address,
    c.city,
    c.province,
    c.country,
    c.website,
    c.phone,
    c.active,
    c.commission_type_id,
    c.commission_value,
    public.st_y((c.location)::public.geometry) AS latitude,
    public.st_x((c.location)::public.geometry) AS longitude,
    c.currency,
    c.cover_photo,
    ct.name AS commission_type_name
   FROM ((public.campgrounds c
     LEFT JOIN public.profiles p ON ((c.owner_id = p.id)))
     LEFT JOIN public.commission_types ct ON ((ct.id = c.commission_type_id)));


--
-- Name: VIEW v_campgrounds_admin; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON VIEW public.v_campgrounds_admin IS 'Admin catalog of all campgrounds + owner identity + commission type name (direct SELECT revoked).';


--
-- Name: get_campgrounds_admin(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_campgrounds_admin(p_id uuid DEFAULT NULL::uuid) RETURNS SETOF public.v_campgrounds_admin
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 IF NOT public.is_platform_admin() THEN
 RAISE EXCEPTION 'platform_admin required'
 USING ERRCODE = '42501';
 END IF;

 RETURN QUERY
 SELECT v.*
 FROM public.v_campgrounds_admin AS v
 WHERE p_id IS NULL OR v.id = p_id
 ORDER BY v.name;
END;
$$;


--
-- Name: FUNCTION get_campgrounds_admin(p_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_campgrounds_admin(p_id uuid) IS 'Returns v_campgrounds_admin rows only for platform_admin. Direct SELECT on the view is revoked from anon/authenticated.';


--
-- Name: guest_count_max(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guest_count_max() RETURNS integer
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  SELECT 20;
$$;


--
-- Name: FUNCTION guest_count_max(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.guest_count_max() IS 'Max party size for search/book guests. Keep in sync with GUEST_COUNT_MAX.';


--
-- Name: guest_count_min(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guest_count_min() RETURNS integer
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  SELECT 1;
$$;


--
-- Name: FUNCTION guest_count_min(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.guest_count_min() IS 'Min party size for search/book guests. Keep in sync with GUEST_COUNT_MIN.';


--
-- Name: handle_new_user(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.handle_new_user() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  default_role_id integer;
BEGIN
  SELECT r.id
  INTO default_role_id
  FROM public.user_roles AS r
  WHERE r.code = 'user'
  LIMIT 1;

  IF default_role_id IS NULL THEN
    RAISE EXCEPTION 'user_roles row with code=user is required for signup'
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.profiles (id, email, role_id)
  VALUES (
    NEW.id,
    public._campy_normalize_profile_email(NEW.id, NEW.email),
    default_role_id
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION handle_new_user(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.handle_new_user() IS 'AFTER INSERT on auth.users: insert profiles row with role_id for user_roles.code = user. Does not read role from raw_user_meta_data. Email via _campy_normalize_profile_email.';


--
-- Name: immutable_unaccent(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.immutable_unaccent(input text) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    SET search_path TO ''
    AS $$
  SELECT extensions.unaccent(input);
$$;


--
-- Name: FUNCTION immutable_unaccent(input text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.immutable_unaccent(input text) IS 'IMMUTABLE unaccent for indexes + guest search (#24). Uses extensions.unaccent.';


--
-- Name: is_campground_park_owner(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_campground_park_owner(p_campground_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.campgrounds AS c
    WHERE c.id = p_campground_id
      AND c.owner_id = (SELECT auth.uid())
  );
$$;


--
-- Name: FUNCTION is_campground_park_owner(p_campground_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.is_campground_park_owner(p_campground_id uuid) IS 'True when auth.uid() is campgrounds.owner_id. SECURITY DEFINER (#103 flags / moderate).';


--
-- Name: is_platform_admin(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_platform_admin() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles AS p
    INNER JOIN public.user_roles AS r ON r.id = p.role_id
    WHERE p.id = (SELECT auth.uid())
      AND r.code = 'platform_admin'
      AND p.deleted_at IS NULL
  );
$$;


--
-- Name: FUNCTION is_platform_admin(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.is_platform_admin() IS 'True when auth.uid() has role platform_admin and profiles.deleted_at IS NULL (#80).';


--
-- Name: is_support_admin(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_support_admin() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles AS p
    INNER JOIN public.user_roles AS r ON r.id = p.role_id
    WHERE p.id = (SELECT auth.uid())
      AND p.deleted_at IS NULL
      AND r.code IN ('admin', 'platform_admin')
  );
$$;


--
-- Name: FUNCTION is_support_admin(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.is_support_admin() IS 'True when auth.uid() has role admin or platform_admin and live profile (L2.4 flagged-reviews queue). Admin = global support; not park-scoped.';


--
-- Name: list_campground_province_raws(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.list_campground_province_raws() RETURNS SETOF text
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT DISTINCT c.province
  FROM public.campgrounds AS c
  WHERE c.active = true
    AND c.province IS NOT NULL
    AND btrim(c.province) <> ''
  ORDER BY 1;
$$;


--
-- Name: FUNCTION list_campground_province_raws(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.list_campground_province_raws() IS 'Guest DISTINCT province spellings from active campgrounds (#24 scale).';


--
-- Name: list_open_flagged_campground_reviews(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.list_open_flagged_campground_reviews(p_limit integer DEFAULT 50) RETURNS TABLE(review_id uuid, campground_id uuid, campground_name text, rating smallint, body text, author_display_name text, review_created_at timestamp with time zone, hidden_at timestamp with time zone, hidden_by_role text, flag_count integer, has_owner_flag boolean, latest_flag_at timestamp with time zone, flags jsonb, context_flag_count integer, has_more boolean)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_limit integer := 50;
  v_context_cap integer := 20;
BEGIN
  IF NOT public.is_support_admin() THEN
    RAISE EXCEPTION 'list_open_flagged_campground_reviews permission denied'
      USING ERRCODE = '42501';
  END IF;

  IF p_limit IS NOT NULL THEN
    IF p_limit < 1 OR p_limit > 100 THEN
      RAISE EXCEPTION 'list_open_flagged_campground_reviews p_limit out of range'
        USING ERRCODE = '22023';
    END IF;
    v_limit := p_limit;
  END IF;

  RETURN QUERY
  WITH open_reviews AS (
    SELECT DISTINCT f.review_id
    FROM public.campground_review_flags AS f
    WHERE f.status = 'open'
  ),
  eligible AS (
    SELECT
      r.id AS review_id,
      r.campground_id,
      c.name AS campground_name,
      r.rating,
      r.body,
      r.author_display_name,
      r.created_at AS review_created_at,
      r.hidden_at,
      r.hidden_by_role,
      f.id AS flag_id,
      f.reason,
      f.is_owner_flag,
      f.created_at AS flag_created_at,
      f.status AS flag_status,
      f.source AS flag_source
    FROM open_reviews AS o
    INNER JOIN public.campground_reviews AS r ON r.id = o.review_id
    INNER JOIN public.campgrounds AS c ON c.id = r.campground_id
    INNER JOIN public.campground_review_flags AS f
      ON f.review_id = r.id
     AND (
       f.status = 'open'
       OR (
         f.status = 'actioned'
         AND f.source = 'report'
         AND r.hidden_at IS NOT NULL
         AND f.created_at <= r.hidden_at
         AND EXISTS (
           SELECT 1
           FROM public.campground_review_flags AS a
           WHERE a.review_id = r.id
             AND a.source = 'owner_hide_audit'
             AND a.status = 'open'
         )
       )
     )
  ),
  ranked AS (
    SELECT
      e.*,
      CASE
        WHEN e.flag_status = 'actioned' THEN
          row_number() OVER (
            PARTITION BY e.review_id, e.flag_status
            ORDER BY e.flag_created_at DESC, e.flag_id DESC
          )
        ELSE 0
      END AS actioned_rank,
      COUNT(*) FILTER (WHERE e.flag_status = 'actioned')
        OVER (PARTITION BY e.review_id) AS context_total
    FROM eligible AS e
  ),
  capped AS (
    SELECT *
    FROM ranked AS r
    WHERE r.flag_status = 'open'
       OR r.actioned_rank <= v_context_cap
  ),
  grouped AS (
    SELECT
      c.review_id,
      c.campground_id,
      c.campground_name,
      c.rating,
      c.body,
      c.author_display_name,
      c.review_created_at,
      c.hidden_at,
      c.hidden_by_role,
      COUNT(*) FILTER (WHERE c.flag_status = 'open')::integer AS flag_count,
      COALESCE(
        BOOL_OR(c.flag_status = 'open' AND c.is_owner_flag),
        false
      ) AS has_owner_flag,
      MAX(c.flag_created_at) FILTER (WHERE c.flag_status = 'open')
        AS latest_flag_at,
      COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'id', c.flag_id,
            'reason', c.reason,
            'isOwnerFlag', c.is_owner_flag,
            'createdAt', c.flag_created_at,
            'status', c.flag_status,
            'source', c.flag_source
          )
          ORDER BY
            (c.flag_status = 'open') DESC,
            c.is_owner_flag DESC,
            c.flag_created_at DESC
        ),
        '[]'::jsonb
      ) AS flags,
      COALESCE(MAX(c.context_total), 0)::integer AS context_flag_count
    FROM capped AS c
    GROUP BY
      c.review_id,
      c.campground_id,
      c.campground_name,
      c.rating,
      c.body,
      c.author_display_name,
      c.review_created_at,
      c.hidden_at,
      c.hidden_by_role
  ),
  counted AS (
    SELECT COUNT(*)::integer AS total FROM grouped
  )
  SELECT
    g.review_id,
    g.campground_id,
    g.campground_name,
    g.rating,
    g.body,
    g.author_display_name,
    g.review_created_at,
    g.hidden_at,
    g.hidden_by_role,
    g.flag_count,
    g.has_owner_flag,
    g.latest_flag_at,
    g.flags,
    g.context_flag_count,
    (c.total > v_limit) AS has_more
  FROM grouped AS g
  CROSS JOIN counted AS c
  ORDER BY g.has_owner_flag DESC, g.latest_flag_at DESC, g.review_id
  LIMIT v_limit;
END;
$$;


--
-- Name: FUNCTION list_open_flagged_campground_reviews(p_limit integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.list_open_flagged_campground_reviews(p_limit integer) IS 'Support admin queue: reviews with open flags, owner open flags first; hard-capped (default 50, max 100) with has_more. Returns hidden_by_role (owner|elevated|null) for role-at-hide (#103d). When a review is hidden and has an open owner_hide_audit, flags JSON also includes up to 20 newest actioned source=report rows with created_at <= hidden_at (context_flag_count = uncapped total). Rank is within actioned rows only. Stack on #119 tip. Additive after #122 list; does not drop hide_rate_limited / scoped unhide.';


--
-- Name: list_orphan_park_media(text, integer, integer, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.list_orphan_park_media(p_project_url text, p_grace_seconds integer DEFAULT 86400, p_limit integer DEFAULT 1000, p_after text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_grace interval;
  v_limit integer;
  v_after text;
BEGIN
  -- Caller is the service-role admin sweep only (requirePlatformAdmin first).
  IF coalesce(auth.role(), '') IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required'
      USING ERRCODE = '42501';
  END IF;

  IF p_project_url IS NULL OR btrim(p_project_url) = '' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'reason', 'missing_supabase_url',
      'scanned', 0,
      'skipped_young', 0,
      'skipped_unknown_age', 0,
      'url_count', 0,
      'unparsed_count', 0,
      'has_more', false,
      'next_after', null,
      'orphans', '[]'::jsonb
    );
  END IF;

  IF p_grace_seconds IS NULL OR p_grace_seconds < 3600 THEN
    RAISE EXCEPTION 'p_grace_seconds must be >= 3600'
      USING ERRCODE = '22023';
  END IF;
  v_grace := make_interval(secs => p_grace_seconds);

  IF p_limit IS NULL OR p_limit < 1 THEN
    RAISE EXCEPTION 'p_limit must be >= 1'
      USING ERRCODE = '22023';
  END IF;
  v_limit := LEAST(p_limit, 5000);

  -- Exact keyset: empty → NULL; do not btrim (next_after is raw max(name)).
  v_after := nullif(p_after, '');
  IF v_after IS NOT NULL AND position('..' in v_after) > 0 THEN
    RAISE EXCEPTION 'p_after must not contain ..'
      USING ERRCODE = '22023';
  END IF;

  -- Single parse via MATERIALIZED CTE (no temp-table DDL); branch on counts in SQL.
  RETURN (
    WITH parsed AS MATERIALIZED (
      SELECT *
      FROM private.park_media_referenced_url_paths(p_project_url)
    ),
    counts AS (
      SELECT
        count(*)::integer AS url_count,
        count(*) FILTER (WHERE path IS NULL)::integer AS unparsed_count,
        count(DISTINCT path) FILTER (WHERE path IS NOT NULL)::integer AS ref_count
      FROM parsed
    ),
    abort AS (
      SELECT
        c.url_count,
        c.unparsed_count,
        c.ref_count,
        CASE
          WHEN c.unparsed_count > 0 THEN 'unparsed_media_urls'
          WHEN c.url_count > 0 AND c.ref_count = 0 THEN 'url_origin_mismatch'
          ELSE NULL
        END AS reason
      FROM counts AS c
    ),
    refs AS (
      SELECT DISTINCT path FROM parsed WHERE path IS NOT NULL
    ),
    objects AS (
      SELECT
        o.name AS object_path,
        o.created_at
      FROM storage.objects AS o
      WHERE o.bucket_id = 'park-media'
        AND o.name IS NOT NULL
        AND o.name <> ''
        AND position('..' in o.name) = 0
        AND coalesce(o.is_delete_marker, false) = false
        -- park-media versioning is assumed off; exclude archived versions if enabled.
        AND o.archived_at IS NULL
    ),
    orphan_all AS (
      SELECT o.object_path, o.created_at
      FROM objects AS o
      WHERE NOT EXISTS (
        SELECT 1 FROM refs AS r WHERE r.path = o.object_path
      )
    ),
    aged AS (
      SELECT
        a.object_path,
        (a.created_at IS NULL) AS unknown_age,
        (
          a.created_at IS NOT NULL
          AND a.created_at < (now() - v_grace)
        ) AS old_enough
      FROM orphan_all AS a
    ),
    candidates AS (
      SELECT object_path
      FROM aged
      WHERE old_enough
        AND (v_after IS NULL OR object_path > v_after)
      ORDER BY object_path
    ),
    page AS (
      SELECT object_path FROM candidates LIMIT v_limit
    ),
    page_stats AS (
      SELECT
        coalesce(
          (SELECT jsonb_agg(p.object_path ORDER BY p.object_path) FROM page AS p),
          '[]'::jsonb
        ) AS orphans,
        (SELECT max(object_path) FROM page) AS next_after,
        (SELECT count(*)::integer FROM page) AS page_len,
        EXISTS (
          SELECT 1 FROM candidates c
          WHERE (SELECT max(object_path) FROM page) IS NOT NULL
            AND c.object_path > (SELECT max(object_path) FROM page)
        ) AS has_more
    ),
    abort_payload AS (
      SELECT jsonb_build_object(
        'ok', false,
        'reason', a.reason,
        'scanned', 0,
        'skipped_young', 0,
        'skipped_unknown_age', 0,
        'url_count', a.url_count,
        'unparsed_count', a.unparsed_count,
        'has_more', false,
        'next_after', null,
        'orphans', '[]'::jsonb
      ) AS payload
      FROM abort AS a
      WHERE a.reason IS NOT NULL
    ),
    ok_payload AS (
      SELECT jsonb_build_object(
        'ok', true,
        'reason', null,
        'scanned', (SELECT count(*)::integer FROM objects),
        'skipped_young', (
          SELECT count(*)::integer FROM aged
          WHERE NOT unknown_age AND NOT old_enough
        ),
        'skipped_unknown_age', (
          SELECT count(*)::integer FROM aged WHERE unknown_age
        ),
        'url_count', (SELECT url_count FROM abort),
        'unparsed_count', (SELECT unparsed_count FROM abort),
        'has_more', coalesce((SELECT has_more FROM page_stats), false),
        'next_after', (SELECT next_after FROM page_stats),
        'orphans', (SELECT orphans FROM page_stats)
      ) AS payload
    )
    SELECT coalesce(
      (SELECT payload FROM abort_payload),
      (SELECT payload FROM ok_payload)
    )
  );
END;
$$;


--
-- Name: FUNCTION list_orphan_park_media(p_project_url text, p_grace_seconds integer, p_limit integer, p_after text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.list_orphan_park_media(p_project_url text, p_grace_seconds integer, p_limit integer, p_after text) IS 'Service-role orphan candidates in park-media (storage.objects anti-join vs campgrounds.cover_photo / sites.photos). Fail-closed on unparsed URLs. Keyset batch via p_limit/p_after/next_after (p_after exact, not btrim). Paths for storage.remove (#57).';


--
-- Name: list_public_campground_reviews(uuid, integer, timestamp with time zone, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.list_public_campground_reviews(p_campground_id uuid, p_limit integer DEFAULT 50, p_after_created_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid) RETURNS TABLE(id uuid, campground_id uuid, rating smallint, body text, author_display_name text, created_at timestamp with time zone, updated_at timestamp with time zone, edited_at timestamp with time zone, owner_reply text, owner_replied_at timestamp with time zone)
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE
  v_limit integer;
BEGIN
  IF p_campground_id IS NULL THEN
    RAISE EXCEPTION 'p_campground_id is required'
      USING ERRCODE = '22023';
  END IF;

  IF (p_after_created_at IS NULL) IS DISTINCT FROM (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'p_after_created_at and p_after_id must both be null or both set'
      USING ERRCODE = '22023';
  END IF;

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 51 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 51 (page_size+1)'
      USING ERRCODE = '22023';
  END IF;
  v_limit := p_limit;

  RETURN QUERY
  SELECT
    r.id,
    r.campground_id,
    r.rating,
    r.body,
    r.author_display_name,
    r.created_at,
    r.updated_at,
    r.edited_at,
    r.owner_reply,
    r.owner_replied_at
  FROM public.campground_reviews AS r
  WHERE r.campground_id = p_campground_id
    AND r.hidden_at IS NULL
    AND r.booking_confirmed
    AND (
      p_after_created_at IS NULL
      OR (r.created_at, r.id) < (p_after_created_at, p_after_id)
    )
  ORDER BY r.created_at DESC, r.id DESC
  LIMIT v_limit;
END;
$$;


--
-- Name: FUNCTION list_public_campground_reviews(p_campground_id uuid, p_limit integer, p_after_created_at timestamp with time zone, p_after_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.list_public_campground_reviews(p_campground_id uuid, p_limit integer, p_after_created_at timestamp with time zone, p_after_id uuid) IS 'Public campground reviews newest-first with optional keyset cursor (created_at, id). Includes owner_reply / owner_replied_at (#103 L2.5). Explicit hidden_at IS NULL AND booking_confirmed. SECURITY INVOKER. p_limit 1..51 (raises 22023 outside). Both after_* null or both set.';


--
-- Name: my_campground_reviews(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.my_campground_reviews(p_campground_id uuid) RETURNS TABLE(id uuid, campground_id uuid, rating smallint, body text, author_display_name text, created_at timestamp with time zone, updated_at timestamp with time zone, edited_at timestamp with time zone, booking_confirmed boolean, hidden_at timestamp with time zone, site_name text, check_in date, check_out date)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT
    r.id,
    r.campground_id,
    r.rating,
    r.body,
    r.author_display_name,
    r.created_at,
    r.updated_at,
    r.edited_at,
    r.booking_confirmed,
    r.hidden_at,
    s.name AS site_name,
    b.check_in,
    b.check_out
  FROM public.campground_reviews AS r
  LEFT JOIN public.bookings AS b ON b.id = r.booking_id
  LEFT JOIN public.sites AS s ON s.id = b.site_id
  WHERE r.user_id = (SELECT auth.uid())
    AND p_campground_id IS NOT NULL
    AND r.campground_id = p_campground_id
  ORDER BY r.created_at DESC;
$$;


--
-- Name: FUNCTION my_campground_reviews(p_campground_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.my_campground_reviews(p_campground_id uuid) IS 'Own reviews for a park (edit UI). SECURITY DEFINER so authenticated SELECT need not grant user_id / booking_id (#103/#112). LEFT JOIN stay site_name + check_in/check_out for edit-select labels (null stay → client date fallback). Requires non-null p_campground_id.';


--
-- Name: my_flagged_review_ids(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.my_flagged_review_ids(p_campground_id uuid) RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT f.review_id
  FROM public.campground_review_flags AS f
  INNER JOIN public.campground_reviews AS r ON r.id = f.review_id
  WHERE f.reporter_id = (SELECT auth.uid())
    AND f.source = 'report'
    AND p_campground_id IS NOT NULL
    AND r.campground_id = p_campground_id
    AND NOT (
      f.status = 'dismissed'
      AND r.edited_at IS NOT NULL
      AND r.edited_at > f.created_at
    );
$$;


--
-- Name: FUNCTION my_flagged_review_ids(p_campground_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.my_flagged_review_ids(p_campground_id uuid) IS 'Review ids the caller has flagged at a park (source=report only). Omits dismissed only when campground_reviews.edited_at > flag.created_at so the guest UI can re-flag after an edit; otherwise keeps dismissed so the button stays off. Owner-hide audits are excluded (#103/#117).';


--
-- Name: my_owned_site_ids(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.my_owned_site_ids() RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT s.id
  FROM public.sites AS s
  INNER JOIN public.campgrounds AS c ON c.id = s.campground_id
  WHERE c.owner_id = (SELECT auth.uid());
$$;


--
-- Name: FUNCTION my_owned_site_ids(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.my_owned_site_ids() IS 'Site ids for campgrounds owned by auth.uid(). SECURITY DEFINER for bookings RLS owner SELECT (#55 / Phase E stub).';


--
-- Name: my_reviewed_booking_ids(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.my_reviewed_booking_ids(p_campground_id uuid) RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT r.booking_id
  FROM public.campground_reviews AS r
  WHERE r.user_id = (SELECT auth.uid())
    AND (
      p_campground_id IS NULL
      OR r.campground_id = p_campground_id
    );
$$;


--
-- Name: FUNCTION my_reviewed_booking_ids(p_campground_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.my_reviewed_booking_ids(p_campground_id uuid) IS 'Booking ids the caller already reviewed for a park (or all parks if null). SECURITY DEFINER so authenticated SELECT need not grant booking_id (#102 r2).';


--
-- Name: normalize_campground_site_filter_params(smallint[], boolean, boolean, text, numeric, text, text[], numeric, date, date, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.normalize_campground_site_filter_params(require_amps smallint[], require_water boolean, require_sewer boolean, require_driveway_type text, min_rig_length numeric, stay_kind text, require_site_types text[] DEFAULT NULL::text[], max_price numeric DEFAULT NULL::numeric, check_in date DEFAULT NULL::date, check_out date DEFAULT NULL::date, guest_count integer DEFAULT NULL::integer) RETURNS TABLE(amps_filter smallint[], required_codes text[], driveway_filter text, min_rig numeric, stay_kind_norm text, site_types_filter text[], max_price_norm numeric, check_in_norm date, check_out_norm date, guest_count_norm integer, has_site_filters boolean)
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT
    n.amps_filter,
    n.required_codes,
    n.driveway_filter,
    n.min_rig,
    n.stay_kind_norm,
    n.site_types_filter,
    n.max_price_norm,
    n.check_in_norm,
    n.check_out_norm,
    n.guest_count_norm,
    (
      cardinality(n.amps_filter) > 0
      OR cardinality(n.required_codes) > 0
      OR n.driveway_filter IS NOT NULL
      OR n.min_rig IS NOT NULL
      OR n.stay_kind_norm IS NOT NULL
      OR n.site_types_filter IS NULL
      OR cardinality(n.site_types_filter) > 0
      OR n.max_price_norm IS NOT NULL
      OR n.dates_requested
      OR n.guest_count_norm IS NOT NULL
    ) AS has_site_filters
  FROM (
    SELECT
      CASE
        WHEN require_amps IS NULL THEN ARRAY[]::smallint[]
        ELSE coalesce(
          (
            SELECT array_agg(DISTINCT v ORDER BY v)
            FROM unnest(require_amps) AS v
            WHERE v = 0
               OR v = ANY (public.electricity_amp_values())
          ),
          ARRAY[]::smallint[]
        )
      END AS amps_filter,
      array_remove(
        ARRAY[
          CASE WHEN coalesce(require_water, false) THEN 'WATER' END,
          CASE WHEN coalesce(require_sewer, false) THEN 'SEWER' END
        ],
        NULL
      ) AS required_codes,
      CASE
        WHEN require_driveway_type IS NULL THEN NULL
        WHEN upper(btrim(require_driveway_type)) IN ('PULL_THROUGH', 'BACK_IN')
          THEN upper(btrim(require_driveway_type))
        ELSE NULL
      END AS driveway_filter,
      CASE
        WHEN min_rig_length IS NULL THEN NULL
        WHEN min_rig_length > 0 THEN min_rig_length
        ELSE NULL
      END AS min_rig,
      CASE
        WHEN stay_kind IS NULL THEN NULL
        WHEN lower(btrim(stay_kind)) IN ('camping', 'lodging')
          THEN lower(btrim(stay_kind))
        ELSE NULL
      END AS stay_kind_norm,
      CASE
        WHEN require_site_types IS NULL THEN ARRAY[]::text[]
        WHEN cardinality(require_site_types) = 0 THEN ARRAY[]::text[]
        WHEN cardinality(require_site_types) > 16 THEN ARRAY[]::text[]
        ELSE (
          SELECT array_agg(DISTINCT upper(btrim(c)) ORDER BY upper(btrim(c)))
          FROM unnest(require_site_types) AS c
          WHERE EXISTS (
            SELECT 1
            FROM public.site_types AS st
            WHERE st.code = upper(btrim(c))
              AND st.guest_filterable
          )
        )
      END AS site_types_filter,
      CASE
        WHEN max_price IS NULL THEN NULL
        WHEN max_price > 0 AND max_price <= 100000 THEN max_price
        ELSE NULL
      END AS max_price_norm,
      CASE
        WHEN check_in IS NULL AND check_out IS NULL THEN NULL
        WHEN d.dates_invalid THEN DATE '2000-01-01'
        ELSE check_in
      END AS check_in_norm,
      CASE
        WHEN check_in IS NULL AND check_out IS NULL THEN NULL
        WHEN d.dates_invalid THEN DATE '2000-01-01'
        ELSE check_out
      END AS check_out_norm,
      CASE
        WHEN guest_count IS NULL THEN NULL
        WHEN guest_count >= public.guest_count_min()
          AND guest_count <= public.guest_count_max()
          THEN guest_count
        ELSE NULL
      END AS guest_count_norm,
      (check_in IS NOT NULL OR check_out IS NOT NULL) AS dates_requested
    FROM (
      SELECT
        (check_in IS NOT NULL OR check_out IS NOT NULL)
        AND (
          check_in IS NULL
          OR check_out IS NULL
          OR check_out <= check_in
          OR (check_out - check_in) > public.booking_max_nights()
          OR check_in < ((timezone('utc', now()))::date - 1)
        ) AS dates_invalid
    ) AS d
  ) AS n;
$$;


--
-- Name: FUNCTION normalize_campground_site_filter_params(require_amps smallint[], require_water boolean, require_sewer boolean, require_driveway_type text, min_rig_length numeric, stay_kind text, require_site_types text[], max_price numeric, check_in date, check_out date, guest_count integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.normalize_campground_site_filter_params(require_amps smallint[], require_water boolean, require_sewer boolean, require_driveway_type text, min_rig_length numeric, stay_kind text, require_site_types text[], max_price numeric, check_in date, check_out date, guest_count integer) IS 'Normalize guest site filters. guest_count (guest_count_min..max) sets has_site_filters for capacity matching (A25); also used for per-person pricing.';


--
-- Name: normalize_guest_amenity_ids(text[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.normalize_guest_amenity_ids(require_amenity_codes text[]) RETURNS uuid[]
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT CASE
    WHEN require_amenity_codes IS NULL THEN ARRAY[]::uuid[]
    WHEN cardinality(require_amenity_codes) = 0 THEN ARRAY[]::uuid[]
    WHEN cardinality(require_amenity_codes) > 64 THEN NULL
    -- Over-long canonical keys are unknown → fail closed (not silently dropped).
    WHEN EXISTS (
      SELECT 1
      FROM unnest(require_amenity_codes) AS c
      WHERE public.amenity_code_canonical_key(c) IS NOT NULL
        AND char_length(public.amenity_code_canonical_key(c)) > 64
    ) THEN NULL
    ELSE (
      WITH keys AS (
        SELECT DISTINCT public.amenity_code_canonical_key(c) AS k
        FROM unnest(require_amenity_codes) AS c
        WHERE public.amenity_code_canonical_key(c) IS NOT NULL
          AND public.amenity_code_canonical_key(c) NOT IN (
            'WATER', 'SEWER', 'DUMP_STATION', 'ELECTRICITY'
          )
      ),
      resolved AS (
        SELECT
          k.k,
          (
            SELECT am.id
            FROM public.amenities AS am
            WHERE public.amenity_code_canonical_key(am.code) = k.k
            LIMIT 1
          ) AS amenity_id
        FROM keys AS k
      )
      SELECT CASE
        WHEN NOT EXISTS (SELECT 1 FROM keys) THEN ARRAY[]::uuid[]
        WHEN (SELECT count(*)::int FROM keys) > 16 THEN NULL
        WHEN EXISTS (SELECT 1 FROM resolved WHERE amenity_id IS NULL) THEN NULL
        ELSE (
          SELECT array_agg(amenity_id ORDER BY k)
          FROM resolved
        )
      END
    )
  END;
$$;


--
-- Name: FUNCTION normalize_guest_amenity_ids(require_amenity_codes text[]); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.normalize_guest_amenity_ids(require_amenity_codes text[]) IS 'Guest park amenity ids (#24/#47). NULL = unknown/oversized/over-long (fail closed); {} = off; else AND.';


--
-- Name: photon_circuit_record_failure(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.photon_circuit_record_failure() RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_count integer;
  v_threshold constant integer := 3;
  v_open_ms constant integer := 30000;
BEGIN
  UPDATE public.photon_circuit_state
  SET failure_count = failure_count + 1
  WHERE id = 1
  RETURNING failure_count INTO v_count;

  IF NOT FOUND THEN
    INSERT INTO public.photon_circuit_state (id, failure_count, open_until)
    VALUES (1, 1, NULL)
    RETURNING failure_count INTO v_count;
  END IF;

  IF v_count >= v_threshold THEN
    UPDATE public.photon_circuit_state
    SET failure_count = 0,
        open_until = clock_timestamp() + make_interval(secs => v_open_ms / 1000.0)
    WHERE id = 1;
    RETURN true;
  END IF;

  RETURN false;
END;
$$;


--
-- Name: FUNCTION photon_circuit_record_failure(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.photon_circuit_record_failure() IS 'Service-role only. Hard-coded threshold=3 / open=30s (#24/#39).';


--
-- Name: photon_circuit_record_success(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.photon_circuit_record_success() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  UPDATE public.photon_circuit_state
  SET failure_count = 0, open_until = NULL
  WHERE id = 1
    AND (failure_count <> 0 OR open_until IS NOT NULL);
END;
$$;


--
-- Name: FUNCTION photon_circuit_record_success(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.photon_circuit_record_success() IS 'Reset Photon circuit after a successful upstream call (#24).';


--
-- Name: photon_proxy_admit(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.photon_proxy_admit(p_client_key text DEFAULT NULL::text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_client text;
  v_ip_cap constant double precision := 8;
  v_ip_refill constant double precision := 1.0 / 500.0;
  v_up_cap constant double precision := 40;
  v_up_refill constant double precision := 1.0 / 100.0;
BEGIN
  -- ~1% of admits: drop idle IP buckets (>1h). Avoids hot-path DELETE every call.
  IF random() < 0.01 THEN
    DELETE FROM public.geocode_rate_buckets
    WHERE bucket_key LIKE 'photon:ip:%'
      AND updated_at < clock_timestamp() - interval '1 hour';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.photon_circuit_state AS s
    WHERE s.id = 1
      AND s.open_until IS NOT NULL
      AND s.open_until > clock_timestamp()
  ) THEN
    RETURN 'circuit_open';
  END IF;

  v_client := nullif(left(btrim(coalesce(p_client_key, '')), 200), '');
  IF v_client IS NOT NULL THEN
    IF v_client NOT LIKE 'photon:ip:%' THEN
      RETURN 'limited';
    END IF;
    IF NOT public._geocode_rate_limit_take_fixed(v_client, v_ip_cap, v_ip_refill) THEN
      RETURN 'limited';
    END IF;
  END IF;

  IF NOT public._geocode_rate_limit_take_fixed(
    'photon:upstream',
    v_up_cap,
    v_up_refill
  ) THEN
    RETURN 'limited';
  END IF;

  RETURN 'ok';
END;
$$;


--
-- Name: FUNCTION photon_proxy_admit(p_client_key text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.photon_proxy_admit(p_client_key text) IS 'Service-role Photon gate: circuit + IP-first + upstream; rare idle cleanup (#24/#39).';


--
-- Name: profiles_set_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.profiles_set_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION profiles_set_updated_at(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.profiles_set_updated_at() IS 'BEFORE UPDATE on profiles: set updated_at = now(). Needed because authenticated cannot UPDATE the updated_at column (server-owned grant allow-list).';


--
-- Name: protect_campground_currency_change(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.protect_campground_currency_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  lock_reason text;
BEGIN
  IF NEW.currency IS NOT DISTINCT FROM OLD.currency THEN
    RETURN NEW;
  END IF;

  PERFORM 1
  FROM public.campgrounds AS c
  WHERE c.id = OLD.id
  FOR UPDATE;

  lock_reason := private.campground_currency_lock_reason(OLD.id);
  IF lock_reason IS NOT NULL THEN
    RAISE EXCEPTION
      'campground_currency_locked:% — cannot change listing currency (no FX)',
      lock_reason
      USING ERRCODE = 'check_violation',
            DETAIL = lock_reason;
  END IF;

  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION protect_campground_currency_change(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.protect_campground_currency_change() IS 'BEFORE UPDATE OF currency: refuse when campground_currency_lock_reason is set. SECURITY DEFINER; DETAIL carries sites|bookings (#24/#52).';


--
-- Name: protect_hookup_amenity_codes(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.protect_hookup_amenity_codes() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  protected_codes text[] := ARRAY['WATER', 'SEWER', 'DUMP_STATION'];
  old_code text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF upper(btrim(OLD.code)) = ANY (protected_codes) THEN
      RAISE EXCEPTION 'protected amenity code cannot be deleted: %', OLD.code
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    old_code := upper(btrim(OLD.code));
    IF old_code = ANY (protected_codes)
       AND upper(btrim(NEW.code)) IS DISTINCT FROM old_code THEN
      RAISE EXCEPTION 'protected amenity code cannot be renamed: %', OLD.code
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION protect_hookup_amenity_codes(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.protect_hookup_amenity_codes() IS 'Blocks delete/rename of WATER, SEWER, DUMP_STATION (guest search-backed codes).';


--
-- Name: protect_seeded_site_type_codes(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.protect_seeded_site_type_codes() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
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


--
-- Name: FUNCTION protect_seeded_site_type_codes(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.protect_seeded_site_type_codes() IS 'Refuse rename/delete and attribute flips of TENT/RV/RV_AND_TENT/LODGING (labels remain editable). Keep in sync with PROTECTED_SITE_TYPE_CODES.';


--
-- Name: record_confirmation_email_outcome(uuid, text, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.record_confirmation_email_outcome(p_booking_id uuid, p_mode text, p_error text DEFAULT NULL::text, p_max_attempts integer DEFAULT 8) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_max integer := GREATEST(COALESCE(p_max_attempts, 8), 0);
  v_error text := NULLIF(btrim(COALESCE(p_error, '')), '');
BEGIN
  IF p_booking_id IS NULL THEN
    RAISE EXCEPTION 'record_confirmation_email_outcome: booking id required'
      USING ERRCODE = '22023';
  END IF;

  IF p_mode IS NULL OR p_mode NOT IN ('success', 'soft', 'counted', 'terminal') THEN
    RAISE EXCEPTION 'record_confirmation_email_outcome: invalid mode %', p_mode
      USING ERRCODE = '22023';
  END IF;

  IF p_mode = 'success' THEN
    -- Clear last_error even after Edge Function stamped sent_at.
    UPDATE public.bookings
    SET
      confirmation_email_last_error = NULL,
      confirmation_email_last_attempt_at = v_now
    WHERE id = p_booking_id;
    RETURN;
  END IF;

  IF p_mode = 'soft' THEN
    UPDATE public.bookings
    SET
      confirmation_email_last_error = COALESCE(v_error, 'unknown'),
      confirmation_email_last_attempt_at = v_now
    WHERE id = p_booking_id
      AND confirmation_email_sent_at IS NULL;
    RETURN;
  END IF;

  IF p_mode = 'terminal' THEN
    UPDATE public.bookings
    SET
      confirmation_email_last_error = COALESCE(v_error, 'unknown'),
      confirmation_email_last_attempt_at = v_now,
      confirmation_email_attempt_count = v_max
    WHERE id = p_booking_id
      AND confirmation_email_sent_at IS NULL;
    RETURN;
  END IF;

  -- counted: atomic increment (overlapping writers cannot drop a failure).
  UPDATE public.bookings
  SET
    confirmation_email_last_error = COALESCE(v_error, 'unknown'),
    confirmation_email_last_attempt_at = v_now,
    confirmation_email_attempt_count = LEAST(
      confirmation_email_attempt_count + 1,
      v_max
    )
  WHERE id = p_booking_id
    AND confirmation_email_sent_at IS NULL;
END;
$$;


--
-- Name: FUNCTION record_confirmation_email_outcome(p_booking_id uuid, p_mode text, p_error text, p_max_attempts integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.record_confirmation_email_outcome(p_booking_id uuid, p_mode text, p_error text, p_max_attempts integer) IS '#93/#99: service_role-only. Modes: success (clear last_error even if sent_at set), soft (no attempt burn), counted (atomic +1), terminal (set attempt_count to max).';


--
-- Name: reject_profile_delete_when_bookings(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reject_profile_delete_when_bookings() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.bookings AS b
    WHERE b.user_id = OLD.id
  ) THEN
    RAISE EXCEPTION
      'Cannot hard-delete profile % while bookings exist; call anonymize_profile_for_deletion (#80)',
      OLD.id
      USING ERRCODE = '23503';
  END IF;
  RETURN OLD;
END;
$$;


--
-- Name: FUNCTION reject_profile_delete_when_bookings(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.reject_profile_delete_when_bookings() IS 'BEFORE DELETE on profiles: fail closed with a clear message when bookings reference the row (#80). RESTRICT remains defense in depth.';


--
-- Name: remove_site_photo(uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.remove_site_photo(p_campground_id uuid, p_site_id uuid, p_photo_url text) RETURNS text[]
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_photos text[];
BEGIN
  IF p_photo_url IS NULL OR btrim(p_photo_url) = '' THEN
    RAISE EXCEPTION 'photo_url required' USING ERRCODE = '22023';
  END IF;

  UPDATE public.sites AS s
  SET
    photos = array_remove(coalesce(s.photos, '{}'::text[]), p_photo_url),
    updated_at = now()
  WHERE s.id = p_site_id
    AND s.campground_id = p_campground_id
    AND p_photo_url = ANY (coalesce(s.photos, '{}'::text[]))
  RETURNING s.photos INTO v_photos;

  IF NOT FOUND THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.sites AS s
      WHERE s.id = p_site_id
        AND s.campground_id = p_campground_id
    ) THEN
      RAISE EXCEPTION 'site not found' USING ERRCODE = 'P0002';
    END IF;
    RAISE EXCEPTION 'photo not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN v_photos;
END;
$$;


--
-- Name: FUNCTION remove_site_photo(p_campground_id uuid, p_site_id uuid, p_photo_url text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.remove_site_photo(p_campground_id uuid, p_site_id uuid, p_photo_url text) IS 'Atomically remove one URL from sites.photos (platform-admin RLS).';


--
-- Name: restrict_campground_updates(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.restrict_campground_updates() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
BEGIN
  IF current_user_role_code() != 'platform_admin' THEN
    IF NEW.owner_id      IS DISTINCT FROM OLD.owner_id OR
       NEW.commission_type_id IS DISTINCT FROM OLD.commission_type_id OR
       NEW.commission_value    IS DISTINCT FROM OLD.commission_value OR
       NEW.active              IS DISTINCT FROM OLD.active THEN
      RAISE EXCEPTION 'Only platform_admin can change owner, commission or active status';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: restrict_profile_role_id_change(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.restrict_profile_role_id_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  platform_admin_role_id integer;
  other_admins integer;
  auth_email text;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'profiles.id is immutable'
      USING ERRCODE = '42501';
  END IF;

  -- Soft-deleted rows: only trusted writers may mutate (anonymize is service_role).
  IF OLD.deleted_at IS NOT NULL
     AND NOT public._campy_is_trusted_profile_writer() THEN
    RAISE EXCEPTION 'Cannot update a soft-deleted profile'
      USING ERRCODE = '42501';
  END IF;

  -- email is server-owned (Auth sync / trusted writers).
  -- supabase_auth_admin is NOT a general trusted writer (must not open role_id).
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    IF public._campy_is_trusted_profile_writer() THEN
      NULL;
    ELSIF session_user = 'supabase_auth_admin' THEN
      SELECT u.email
      INTO auth_email
      FROM auth.users AS u
      WHERE u.id = NEW.id;

      -- Allow only when the new profiles.email matches Auth (normalized the same
      -- way as signup/sync). Equivalent to matching auth.users.email when that
      -- value is non-null; covers NULL/placeholder when email-less.
      IF NEW.email IS NOT DISTINCT FROM public._campy_normalize_profile_email(NEW.id, auth_email) THEN
        NULL;
      ELSE
        RAISE EXCEPTION 'Only a trusted server path can change profiles.email'
          USING ERRCODE = '42501';
      END IF;
    ELSE
      RAISE EXCEPTION 'Only a trusted server path can change profiles.email'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.role_id IS DISTINCT FROM OLD.role_id THEN
    IF public._campy_is_trusted_profile_writer() THEN
      NULL; -- SQL Editor / service_role; still apply last-admin unless DB owner
    ELSIF public.is_platform_admin() THEN
      NULL; -- admin via set_user_role (SECURITY DEFINER) or future paths
    ELSE
      RAISE EXCEPTION 'Only platform_admin can change role_id'
        USING ERRCODE = '42501';
    END IF;

    -- Refuse leaving zero platform_admin profiles (except postgres/supabase_admin recovery).
    IF session_user NOT IN ('postgres', 'supabase_admin') THEN
      -- Serialize concurrent demotions. Advisory xact lock alone (no FOR UPDATE):
      -- the row being updated is already locked by the outer UPDATE; FOR UPDATE on
      -- other admin rows can deadlock (40P01). Under READ COMMITTED each statement
      -- gets a fresh snapshot, so COUNT after the lock sees committed demotions.
      -- Concurrent last-admin races should yield one success + one P0001 (not 40P01).
      PERFORM pg_advisory_xact_lock(hashtext('campy_platform_admin_roles'));

      SELECT r.id
      INTO platform_admin_role_id
      FROM public.user_roles AS r
      WHERE r.code = 'platform_admin'
      LIMIT 1;

      IF platform_admin_role_id IS NOT NULL
         AND OLD.role_id = platform_admin_role_id
         AND NEW.role_id IS DISTINCT FROM platform_admin_role_id THEN
        SELECT COUNT(*)::integer
        INTO other_admins
        FROM public.profiles AS p
        WHERE p.role_id = platform_admin_role_id
          AND p.id IS DISTINCT FROM OLD.id
          AND p.deleted_at IS NULL;

        IF other_admins = 0 THEN
          RAISE EXCEPTION 'cannot demote the last platform_admin'
            USING ERRCODE = 'P0001';
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION restrict_profile_role_id_change(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.restrict_profile_role_id_change() IS 'BEFORE UPDATE on profiles: lock id/email/role_id. Email: trusted writer or supabase_auth_admin sync. Soft-deleted rows refuse non-trusted updates. role_id: platform_admin or trusted writer; last-admin COUNT excludes soft-deleted profiles (#80).';


--
-- Name: search_campgrounds(text, text[], smallint[], boolean, boolean, boolean, text, numeric, text, text[], numeric, text[], text, text, integer, date, date, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.search_campgrounds(q text DEFAULT NULL::text, province_aliases text[] DEFAULT NULL::text[], require_amps smallint[] DEFAULT NULL::smallint[], require_water boolean DEFAULT false, require_sewer boolean DEFAULT false, require_dump_station boolean DEFAULT false, require_driveway_type text DEFAULT NULL::text, min_rig_length numeric DEFAULT NULL::numeric, stay_kind text DEFAULT NULL::text, require_site_types text[] DEFAULT NULL::text[], max_price numeric DEFAULT NULL::numeric, require_amenity_codes text[] DEFAULT NULL::text[], filter_currency text DEFAULT NULL::text, sort_key text DEFAULT 'name'::text, result_limit integer DEFAULT 200, check_in date DEFAULT NULL::date, check_out date DEFAULT NULL::date, guest_count integer DEFAULT NULL::integer) RETURNS TABLE(id uuid, name text, description text, address text, city text, province text, country text, website text, phone text, latitude double precision, longitude double precision, min_price_per_night numeric, price_currency text, cover_photo text, average_rating numeric, review_count integer)
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE
  v_sort text;
  v_limit integer;
BEGIN
  PERFORM public.campground_search_prepare();

  v_sort := CASE
    WHEN lower(btrim(coalesce(sort_key, 'name'))) IN (
      'name', 'name-desc', 'city', 'province', 'price', 'price-desc', 'rating'
    ) THEN lower(btrim(sort_key))
    ELSE 'name'
  END;
  v_limit := least(greatest(coalesce(result_limit, 200), 1), 500);

  RETURN QUERY
  WITH params AS (
    SELECT
      nullif(left(btrim(coalesce(q, '')), 100), '') AS q_raw,
      nullif(
        replace(
          replace(
            replace(
              left(btrim(coalesce(q, '')), 100),
              chr(92),
              chr(92) || chr(92)
            ),
            '%',
            chr(92) || '%'
          ),
          '_',
          chr(92) || '_'
        ),
        ''
      ) AS q_pat,
      CASE
        WHEN province_aliases IS NULL THEN NULL
        WHEN cardinality(province_aliases) = 0 THEN ARRAY[]::text[]
        WHEN cardinality(province_aliases) > 32 THEN ARRAY[]::text[]
        ELSE coalesce(
          (
            SELECT array_agg(lower(btrim(a)))
            FROM unnest(province_aliases) AS a
            WHERE btrim(a) <> ''
              AND char_length(btrim(a)) <= 100
          ),
          ARRAY[]::text[]
        )
      END AS province_aliases_norm,
      n.amps_filter,
      n.required_codes,
      coalesce(require_dump_station, false) AS require_dump,
      public.normalize_guest_amenity_ids(require_amenity_codes) AS amenity_ids,
      n.driveway_filter,
      n.min_rig,
      n.stay_kind_norm,
      n.site_types_filter,
      n.max_price_norm,
      n.check_in_norm,
      n.check_out_norm,
      n.guest_count_norm,
      n.has_site_filters,
      (v_sort IN ('price', 'price-desc')) AS price_sort,
      -- Scope only when max_price is set (price sort alone must not hide parks).
      -- Missing → CAD; unknown → '' (matches no listing currency).
      CASE
        WHEN n.max_price_norm IS NULL THEN NULL
        WHEN public.normalize_listing_currency(search_campgrounds.filter_currency)
          IS NOT NULL
          THEN public.normalize_listing_currency(search_campgrounds.filter_currency)
        WHEN search_campgrounds.filter_currency IS NULL
          OR btrim(coalesce(search_campgrounds.filter_currency, '')) = ''
          THEN 'CAD'
        ELSE ''
      END AS price_currency_norm,
      -- Preferred currency for price-sort grouping only (not a filter): selected or CAD.
      coalesce(
        public.normalize_listing_currency(search_campgrounds.filter_currency),
        'CAD'
      ) AS sort_currency_pref
    FROM public.normalize_campground_site_filter_params(
      require_amps,
      require_water,
      require_sewer,
      require_driveway_type,
      min_rig_length,
      stay_kind,
      require_site_types,
      max_price,
      check_in,
      check_out,
      guest_count
    ) AS n
  ),
  base AS (
    SELECT
      c.id,
      c.name,
      c.description,
      c.address,
      c.city,
      c.province,
      c.country,
      c.currency,
      c.website,
      c.phone,
      c.cover_photo,
      CASE
        WHEN c.location IS NULL THEN NULL
        ELSE public.st_y(c.location::public.geometry)
      END AS latitude,
      CASE
        WHEN c.location IS NULL THEN NULL
        ELSE public.st_x(c.location::public.geometry)
      END AS longitude,
      p.amps_filter,
      p.required_codes,
      p.driveway_filter,
      p.min_rig,
      p.stay_kind_norm,
      p.site_types_filter,
      p.max_price_norm,
      p.check_in_norm,
      p.check_out_norm,
      p.guest_count_norm,
      p.has_site_filters,
      p.price_sort,
      p.sort_currency_pref
    FROM public.campgrounds AS c
    CROSS JOIN params AS p
    WHERE c.active = true
      AND public.campground_text_matches(c.name, c.city, c.province, p.q_pat, p.q_raw)
      AND (
        p.province_aliases_norm IS NULL
        OR lower(btrim(c.province)) = ANY (p.province_aliases_norm)
      )
      AND (
        p.price_currency_norm IS NULL
        OR c.currency = p.price_currency_norm
      )
      AND (
        NOT p.require_dump
        OR EXISTS (
          SELECT 1
          FROM public.campground_amenities AS ca
          JOIN public.amenities AS am ON am.id = ca.amenity_id
          WHERE ca.campground_id = c.id
            AND am.code = 'DUMP_STATION'
        )
      )
      AND (
        p.amenity_ids IS NOT NULL
        AND (
          cardinality(p.amenity_ids) = 0
          OR (
            SELECT count(*)::int
            FROM public.campground_amenities AS ca
            WHERE ca.campground_id = c.id
              AND ca.amenity_id = ANY (p.amenity_ids)
          ) = cardinality(p.amenity_ids)
        )
      )
  ),
  priced AS (
    SELECT
      b.*,
      CASE
        WHEN b.has_site_filters OR b.price_sort THEN
          public.campground_matching_site_min_price(
            b.id,
            b.amps_filter,
            b.required_codes,
            b.driveway_filter,
            b.min_rig,
            b.stay_kind_norm,
            b.site_types_filter,
            b.max_price_norm,
            b.check_in_norm,
            b.check_out_norm,
            b.guest_count_norm
          )
        ELSE NULL
      END AS min_price_early
    FROM base AS b
  ),
  rating_stats AS (
    -- Early join only for sort_key=rating (ORDER BY). Card OUT columns come from
    -- LATERAL on the limited set when not sorting by rating (perf follow-up).
    SELECT
      rs.campground_id,
      rs.average_rating,
      rs.review_count
    FROM public.v_campground_review_stats AS rs
    WHERE v_sort = 'rating'
  ),
  filtered AS (
    SELECT
      pr.*,
      s.average_rating,
      s.review_count
    FROM priced AS pr
    LEFT JOIN rating_stats AS s
      ON s.campground_id = pr.id
    WHERE NOT pr.has_site_filters
      OR pr.min_price_early IS NOT NULL
  ),
  limited AS (
    SELECT *
    FROM (
      SELECT
        f.*,
        row_number() OVER (
          ORDER BY
            -- Preferred currency first so LIMIT cannot starve other currencies (#51).
            CASE
              WHEN v_sort IN ('price', 'price-desc')
                THEN (f.currency IS DISTINCT FROM f.sort_currency_pref)::int
            END ASC,
            CASE WHEN v_sort = 'price' THEN f.min_price_early END ASC NULLS LAST,
            CASE WHEN v_sort = 'price-desc' THEN f.min_price_early END DESC NULLS LAST,
            -- A26: plain average intentional MVP; review_count secondary only (no Bayesian).
            CASE WHEN v_sort = 'rating' THEN f.average_rating END DESC NULLS LAST,
            CASE WHEN v_sort = 'rating' THEN f.review_count END DESC NULLS LAST,
            CASE WHEN v_sort = 'city' THEN lower(coalesce(f.city, '')) END ASC NULLS LAST,
            CASE WHEN v_sort = 'province' THEN lower(coalesce(f.province, '')) END ASC NULLS LAST,
            CASE WHEN v_sort = 'name-desc' THEN lower(f.name) END DESC NULLS LAST,
            lower(f.name) ASC,
            f.id ASC
        ) AS sort_rank
      FROM filtered AS f
    ) AS ranked
    WHERE sort_rank <= v_limit
  )
  SELECT
    l.id,
    l.name,
    l.description,
    l.address,
    l.city,
    l.province,
    l.country,
    l.website,
    l.phone,
    l.latitude,
    l.longitude,
    coalesce(
      l.min_price_early,
      public.campground_matching_site_min_price(
        l.id,
        ARRAY[]::smallint[],
        ARRAY[]::text[],
        NULL,
        NULL,
        NULL,
        ARRAY[]::text[],
        NULL,
        NULL,
        NULL,
        l.guest_count_norm
      )
    ) AS min_price_per_night,
    l.currency AS price_currency,
    l.cover_photo,
    CASE
      WHEN v_sort = 'rating' THEN l.average_rating
      ELSE card.average_rating
    END AS average_rating,
    CASE
      WHEN v_sort = 'rating' THEN coalesce(l.review_count, 0)
      ELSE coalesce(card.review_count, 0)
    END AS review_count
  FROM limited AS l
  LEFT JOIN LATERAL (
    SELECT
      count(*)::integer AS review_count,
      round(avg(r.rating)::numeric, 2) AS average_rating
    FROM public.campground_reviews AS r
    WHERE v_sort <> 'rating'
      AND r.campground_id = l.id
      AND r.hidden_at IS NULL
      AND r.booking_confirmed
  ) AS card ON true
  ORDER BY l.sort_rank;
END;
$$;


--
-- Name: FUNCTION search_campgrounds(q text, province_aliases text[], require_amps smallint[], require_water boolean, require_sewer boolean, require_dump_station boolean, require_driveway_type text, min_rig_length numeric, stay_kind text, require_site_types text[], max_price numeric, require_amenity_codes text[], filter_currency text, sort_key text, result_limit integer, check_in date, check_out date, guest_count integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.search_campgrounds(q text, province_aliases text[], require_amps smallint[], require_water boolean, require_sewer boolean, require_dump_station boolean, require_driveway_type text, min_rig_length numeric, stay_kind text, require_site_types text[], max_price numeric, require_amenity_codes text[], filter_currency text, sort_key text, result_limit integer, check_in date, check_out date, guest_count integer) IS 'Guest campground search. Returns average_rating/review_count for list cards. sort_key=rating joins v_campground_review_stats early for ORDER BY; other sorts LATERAL-aggregate only the limited rows. review_count coalesced to 0. Plain average is A26 MVP.';


--
-- Name: search_campgrounds_near(double precision, double precision, double precision, text, text[], smallint[], boolean, boolean, boolean, text, numeric, text, text[], numeric, text[], text, text, integer, date, date, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.search_campgrounds_near(lat double precision, lng double precision, radius_m double precision, q text DEFAULT NULL::text, province_aliases text[] DEFAULT NULL::text[], require_amps smallint[] DEFAULT NULL::smallint[], require_water boolean DEFAULT false, require_sewer boolean DEFAULT false, require_dump_station boolean DEFAULT false, require_driveway_type text DEFAULT NULL::text, min_rig_length numeric DEFAULT NULL::numeric, stay_kind text DEFAULT NULL::text, require_site_types text[] DEFAULT NULL::text[], max_price numeric DEFAULT NULL::numeric, require_amenity_codes text[] DEFAULT NULL::text[], filter_currency text DEFAULT NULL::text, sort_key text DEFAULT 'distance'::text, result_limit integer DEFAULT 200, check_in date DEFAULT NULL::date, check_out date DEFAULT NULL::date, guest_count integer DEFAULT NULL::integer) RETURNS TABLE(id uuid, name text, description text, address text, city text, province text, country text, website text, phone text, latitude double precision, longitude double precision, distance_m double precision, min_price_per_night numeric, price_currency text, cover_photo text, average_rating numeric, review_count integer)
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE
  v_sort text;
  v_limit integer;
BEGIN
  PERFORM public.campground_search_prepare();

  v_sort := CASE
    WHEN lower(btrim(coalesce(sort_key, 'distance'))) IN (
      'distance', 'name', 'name-desc', 'city', 'province', 'price', 'price-desc', 'rating'
    ) THEN lower(btrim(coalesce(sort_key, 'distance')))
    ELSE 'distance'
  END;
  v_limit := least(greatest(coalesce(result_limit, 200), 1), 500);

  RETURN QUERY
  WITH params AS (
    SELECT
      search_campgrounds_near.lat AS lat,
      search_campgrounds_near.lng AS lng,
      search_campgrounds_near.radius_m AS radius_raw,
      nullif(left(btrim(coalesce(search_campgrounds_near.q, '')), 100), '') AS q_raw,
      nullif(
        replace(
          replace(
            replace(
              left(btrim(coalesce(search_campgrounds_near.q, '')), 100),
              chr(92),
              chr(92) || chr(92)
            ),
            '%',
            chr(92) || '%'
          ),
          '_',
          chr(92) || '_'
        ),
        ''
      ) AS q_pat,
      CASE
        WHEN search_campgrounds_near.province_aliases IS NULL THEN NULL
        WHEN cardinality(search_campgrounds_near.province_aliases) = 0 THEN ARRAY[]::text[]
        WHEN cardinality(search_campgrounds_near.province_aliases) > 32 THEN ARRAY[]::text[]
        ELSE coalesce(
          (
            SELECT array_agg(lower(btrim(a)))
            FROM unnest(search_campgrounds_near.province_aliases) AS a
            WHERE btrim(a) <> ''
              AND char_length(btrim(a)) <= 100
          ),
          ARRAY[]::text[]
        )
      END AS province_aliases_norm,
      n.amps_filter,
      n.required_codes,
      coalesce(search_campgrounds_near.require_dump_station, false) AS require_dump,
      public.normalize_guest_amenity_ids(
        search_campgrounds_near.require_amenity_codes
      ) AS amenity_ids,
      n.driveway_filter,
      n.min_rig,
      n.stay_kind_norm,
      n.site_types_filter,
      n.max_price_norm,
      n.check_in_norm,
      n.check_out_norm,
      n.guest_count_norm,
      n.has_site_filters,
      (v_sort IN ('price', 'price-desc')) AS price_sort,
      CASE
        WHEN n.max_price_norm IS NULL THEN NULL
        WHEN public.normalize_listing_currency(search_campgrounds_near.filter_currency)
          IS NOT NULL
          THEN public.normalize_listing_currency(search_campgrounds_near.filter_currency)
        WHEN search_campgrounds_near.filter_currency IS NULL
          OR btrim(coalesce(search_campgrounds_near.filter_currency, '')) = ''
          THEN 'CAD'
        ELSE ''
      END AS price_currency_norm,
      coalesce(
        public.normalize_listing_currency(search_campgrounds_near.filter_currency),
        'CAD'
      ) AS sort_currency_pref
    FROM public.normalize_campground_site_filter_params(
      search_campgrounds_near.require_amps,
      search_campgrounds_near.require_water,
      search_campgrounds_near.require_sewer,
      search_campgrounds_near.require_driveway_type,
      search_campgrounds_near.min_rig_length,
      search_campgrounds_near.stay_kind,
      search_campgrounds_near.require_site_types,
      search_campgrounds_near.max_price,
      search_campgrounds_near.check_in,
      search_campgrounds_near.check_out,
      search_campgrounds_near.guest_count
    ) AS n
  ),
  origin AS (
    SELECT
      public.ST_SetSRID(
        public.ST_MakePoint(p.lng, p.lat),
        4326
      )::public.geography AS geog,
      least(greatest(p.radius_raw, 0), 200000) AS radius_m,
      p.q_pat,
      p.q_raw,
      p.province_aliases_norm,
      p.amps_filter,
      p.required_codes,
      p.require_dump,
      p.amenity_ids,
      p.driveway_filter,
      p.min_rig,
      p.stay_kind_norm,
      p.site_types_filter,
      p.max_price_norm,
      p.check_in_norm,
      p.check_out_norm,
      p.guest_count_norm,
      p.has_site_filters,
      p.price_sort,
      p.price_currency_norm,
      p.sort_currency_pref
    FROM params AS p
    WHERE p.lat IS NOT NULL
      AND p.lng IS NOT NULL
      AND p.radius_raw IS NOT NULL
      AND p.lat NOT IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)
      AND p.lng NOT IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)
      AND p.radius_raw NOT IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)
      AND p.lat BETWEEN -90 AND 90
      AND p.lng BETWEEN -180 AND 180
      AND NOT (p.lat = 0 AND p.lng = 0)
  ),
  base AS (
    SELECT
      c.id,
      c.name,
      c.description,
      c.address,
      c.city,
      c.province,
      c.country,
      c.currency,
      c.website,
      c.phone,
      c.cover_photo,
      public.st_y(c.location::public.geometry) AS latitude,
      public.st_x(c.location::public.geometry) AS longitude,
      public.ST_Distance(c.location, o.geog) AS distance_m,
      o.amps_filter,
      o.required_codes,
      o.driveway_filter,
      o.min_rig,
      o.stay_kind_norm,
      o.site_types_filter,
      o.max_price_norm,
      o.check_in_norm,
      o.check_out_norm,
      o.guest_count_norm,
      o.has_site_filters,
      o.price_sort,
      o.sort_currency_pref
    FROM public.campgrounds AS c
    CROSS JOIN origin AS o
    WHERE c.active = true
      AND c.location IS NOT NULL
      AND public.ST_DWithin(c.location, o.geog, o.radius_m)
      AND public.campground_text_matches(c.name, c.city, c.province, o.q_pat, o.q_raw)
      AND (
        o.province_aliases_norm IS NULL
        OR lower(btrim(c.province)) = ANY (o.province_aliases_norm)
      )
      AND (
        o.price_currency_norm IS NULL
        OR c.currency = o.price_currency_norm
      )
      AND (
        NOT o.require_dump
        OR EXISTS (
          SELECT 1
          FROM public.campground_amenities AS ca
          JOIN public.amenities AS am ON am.id = ca.amenity_id
          WHERE ca.campground_id = c.id
            AND am.code = 'DUMP_STATION'
        )
      )
      AND (
        o.amenity_ids IS NOT NULL
        AND (
          cardinality(o.amenity_ids) = 0
          OR (
            SELECT count(*)::int
            FROM public.campground_amenities AS ca
            WHERE ca.campground_id = c.id
              AND ca.amenity_id = ANY (o.amenity_ids)
          ) = cardinality(o.amenity_ids)
        )
      )
  ),
  priced AS (
    SELECT
      b.*,
      CASE
        WHEN b.has_site_filters OR b.price_sort THEN
          public.campground_matching_site_min_price(
            b.id,
            b.amps_filter,
            b.required_codes,
            b.driveway_filter,
            b.min_rig,
            b.stay_kind_norm,
            b.site_types_filter,
            b.max_price_norm,
            b.check_in_norm,
            b.check_out_norm,
            b.guest_count_norm
          )
        ELSE NULL
      END AS min_price_early
    FROM base AS b
  ),
  rating_stats AS (
    -- Early join only for sort_key=rating (ORDER BY). Card OUT columns come from
    -- LATERAL on the limited set when not sorting by rating (perf follow-up).
    SELECT
      rs.campground_id,
      rs.average_rating,
      rs.review_count
    FROM public.v_campground_review_stats AS rs
    WHERE v_sort = 'rating'
  ),
  filtered AS (
    SELECT
      pr.*,
      s.average_rating,
      s.review_count
    FROM priced AS pr
    LEFT JOIN rating_stats AS s
      ON s.campground_id = pr.id
    WHERE NOT pr.has_site_filters
      OR pr.min_price_early IS NOT NULL
  ),
  limited AS (
    SELECT *
    FROM (
      SELECT
        f.*,
        row_number() OVER (
          ORDER BY
            CASE
              WHEN v_sort IN ('price', 'price-desc')
                THEN (f.currency IS DISTINCT FROM f.sort_currency_pref)::int
            END ASC,
            CASE WHEN v_sort = 'price' THEN f.min_price_early END ASC NULLS LAST,
            CASE WHEN v_sort = 'price-desc' THEN f.min_price_early END DESC NULLS LAST,
            -- A26: plain average intentional MVP; review_count secondary only (no Bayesian).
            CASE WHEN v_sort = 'rating' THEN f.average_rating END DESC NULLS LAST,
            CASE WHEN v_sort = 'rating' THEN f.review_count END DESC NULLS LAST,
            CASE WHEN v_sort = 'city' THEN lower(coalesce(f.city, '')) END ASC NULLS LAST,
            CASE WHEN v_sort = 'province' THEN lower(coalesce(f.province, '')) END ASC NULLS LAST,
            CASE WHEN v_sort = 'name' THEN lower(f.name) END ASC NULLS LAST,
            CASE WHEN v_sort = 'name-desc' THEN lower(f.name) END DESC NULLS LAST,
            CASE WHEN v_sort = 'distance' THEN f.distance_m END ASC NULLS LAST,
            CASE WHEN v_sort <> 'distance' THEN f.distance_m END ASC NULLS LAST,
            lower(f.name) ASC,
            f.id ASC
        ) AS sort_rank
      FROM filtered AS f
    ) AS ranked
    WHERE sort_rank <= v_limit
  )
  SELECT
    l.id,
    l.name,
    l.description,
    l.address,
    l.city,
    l.province,
    l.country,
    l.website,
    l.phone,
    l.latitude,
    l.longitude,
    l.distance_m,
    coalesce(
      l.min_price_early,
      public.campground_matching_site_min_price(
        l.id,
        ARRAY[]::smallint[],
        ARRAY[]::text[],
        NULL,
        NULL,
        NULL,
        ARRAY[]::text[],
        NULL,
        NULL,
        NULL,
        l.guest_count_norm
      )
    ) AS min_price_per_night,
    l.currency AS price_currency,
    l.cover_photo,
    CASE
      WHEN v_sort = 'rating' THEN l.average_rating
      ELSE card.average_rating
    END AS average_rating,
    CASE
      WHEN v_sort = 'rating' THEN coalesce(l.review_count, 0)
      ELSE coalesce(card.review_count, 0)
    END AS review_count
  FROM limited AS l
  LEFT JOIN LATERAL (
    SELECT
      count(*)::integer AS review_count,
      round(avg(r.rating)::numeric, 2) AS average_rating
    FROM public.campground_reviews AS r
    WHERE v_sort <> 'rating'
      AND r.campground_id = l.id
      AND r.hidden_at IS NULL
      AND r.booking_confirmed
  ) AS card ON true
  ORDER BY l.sort_rank;
END;
$$;


--
-- Name: FUNCTION search_campgrounds_near(lat double precision, lng double precision, radius_m double precision, q text, province_aliases text[], require_amps smallint[], require_water boolean, require_sewer boolean, require_dump_station boolean, require_driveway_type text, min_rig_length numeric, stay_kind text, require_site_types text[], max_price numeric, require_amenity_codes text[], filter_currency text, sort_key text, result_limit integer, check_in date, check_out date, guest_count integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.search_campgrounds_near(lat double precision, lng double precision, radius_m double precision, q text, province_aliases text[], require_amps smallint[], require_water boolean, require_sewer boolean, require_dump_station boolean, require_driveway_type text, min_rig_length numeric, stay_kind text, require_site_types text[], max_price numeric, require_amenity_codes text[], filter_currency text, sort_key text, result_limit integer, check_in date, check_out date, guest_count integer) IS 'Guest near search. Returns average_rating/review_count for list cards. sort_key=rating joins stats early for ORDER BY; other sorts LATERAL on limited rows. review_count coalesced to 0. Distance default.';


--
-- Name: set_campground_review_hidden(uuid, boolean, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_campground_review_hidden(p_review_id uuid, p_hide boolean, p_reason text DEFAULT NULL::text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_campground_id uuid;
  v_hidden_at timestamptz;
  v_hidden_by uuid;
  v_hidden_by_role text;
  v_edited_at timestamptz;
  v_elevated_unhide_at timestamptz;
  v_reason text;
  v_caller_elevated boolean;
  v_updated integer;
  v_recent_audits integer;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'set_campground_review_hidden requires live authenticated user'
      USING ERRCODE = '42501';
  END IF;

  IF p_hide IS NULL THEN
    RAISE EXCEPTION 'set_campground_review_hidden p_hide is required'
      USING ERRCODE = '22023';
  END IF;

  SELECT
    r.campground_id,
    r.hidden_at,
    r.hidden_by,
    r.hidden_by_role,
    r.edited_at,
    r.elevated_unhide_at
    INTO
      v_campground_id,
      v_hidden_at,
      v_hidden_by,
      v_hidden_by_role,
      v_edited_at,
      v_elevated_unhide_at
  FROM public.campground_reviews AS r
  WHERE r.id = p_review_id
  FOR UPDATE;

  IF v_campground_id IS NULL THEN
    RAISE EXCEPTION 'set_campground_review_hidden review not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.can_moderate_campground_reviews(v_campground_id) THEN
    RAISE EXCEPTION 'set_campground_review_hidden permission denied'
      USING ERRCODE = '42501';
  END IF;

  v_caller_elevated := public.is_support_admin();

  IF p_hide THEN
    IF v_hidden_at IS NOT NULL THEN
      RETURN p_review_id;
    END IF;

    -- Hugo L2.4a: shared with can_hide / moderation_caps pre-signal.
    IF public._campy_owner_hide_blocked(v_elevated_unhide_at, v_caller_elevated) THEN
      RAISE EXCEPTION 'set_campground_review_hidden cannot hide after elevated unhide'
        USING ERRCODE = '42501',
              DETAIL = 'cannot_hide_elevated_unhide';
    END IF;

    v_reason := p_reason;
    IF v_reason IS NOT NULL THEN
      v_reason := replace(v_reason, E'\r\n', E'\n');
      v_reason := replace(v_reason, E'\r', E'\n');
      v_reason := NULLIF(btrim(v_reason, E' \n\t'), '');
    END IF;

    IF v_reason IS NULL THEN
      RAISE EXCEPTION 'set_campground_review_hidden reason required'
        USING ERRCODE = '23502';
    END IF;

    -- Cap audit appends before mutating (same txn rolls back on raise).
    IF NOT v_caller_elevated THEN
      SELECT COUNT(*)::integer
        INTO v_recent_audits
      FROM public.campground_review_flags AS f
      WHERE f.review_id = p_review_id
        AND f.reporter_id = v_uid
        AND f.source = 'owner_hide_audit'
        AND f.created_at > (now() - interval '1 hour');

      IF v_recent_audits >= 5 THEN
        RAISE EXCEPTION 'set_campground_review_hidden owner hide rate limited'
          USING ERRCODE = 'U0006',
                DETAIL = 'hide_rate_limited';
      END IF;
    END IF;

    PERFORM set_config('campy.review_moderate', '1', true);

    UPDATE public.campground_reviews AS r
    SET
      hidden_at = now(),
      hidden_by = v_uid,
      hidden_reason = v_reason,
      hidden_by_role = CASE
        WHEN v_caller_elevated THEN 'elevated'
        ELSE 'owner'
      END,
      -- Elevated hide reverses prior "keep visible" approval (Hugo L2.4a).
      -- Owner hide only succeeds when stamp already NULL.
      elevated_unhide_at = NULL,
      updated_at = now()
    WHERE r.id = p_review_id
      AND r.hidden_at IS NULL;

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated > 0 THEN
      UPDATE public.campground_review_flags AS f
      SET status = 'actioned'
      WHERE f.review_id = p_review_id
        AND f.status = 'open';

      -- Park owner hide: append a new audit row (do not upsert a prior report).
      IF NOT v_caller_elevated THEN
        INSERT INTO public.campground_review_flags (
          review_id,
          reporter_id,
          reason,
          status,
          is_owner_flag,
          source
        )
        VALUES (
          p_review_id,
          v_uid,
          v_reason,
          'open',
          true,
          'owner_hide_audit'
        );
      END IF;
    END IF;

    PERFORM set_config('campy.review_moderate', '', true);
  ELSE
    IF v_hidden_at IS NULL THEN
      RETURN p_review_id;
    END IF;

    -- Non-elevated unhide is uid-based (Hugo V1): only the same person who
    -- hid may unhide an owner-stamped hide — not any current park owner
    -- after ownership transfer / hard-deleted hider. Elevated stamps
    -- (incl. demoted-admin) use a distinct DETAIL.
    IF NOT v_caller_elevated THEN
      IF v_hidden_by_role IS DISTINCT FROM 'owner' THEN
        RAISE EXCEPTION 'set_campground_review_hidden cannot unhide elevated hide'
          USING ERRCODE = '42501',
                DETAIL = 'cannot_unhide_elevated_hide';
      END IF;

      IF v_hidden_by IS DISTINCT FROM v_uid THEN
        RAISE EXCEPTION 'set_campground_review_hidden cannot unhide another moderator hide'
          USING ERRCODE = '42501',
                DETAIL = 'cannot_unhide_others_hide';
      END IF;
    END IF;

    PERFORM set_config('campy.review_moderate', '1', true);

    UPDATE public.campground_reviews AS r
    SET
      hidden_at = NULL,
      hidden_by = NULL,
      hidden_reason = NULL,
      hidden_by_role = NULL,
      -- Elevated unhide approves current content (Hugo L2.4a). Owner unhide
      -- leaves any prior elevated_unhide_at alone.
      elevated_unhide_at = CASE
        WHEN v_caller_elevated THEN now()
        ELSE r.elevated_unhide_at
      END,
      updated_at = now()
    WHERE r.id = p_review_id
      AND r.hidden_at IS NOT NULL;

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated > 0 THEN
      -- Dismiss owner-hide audit(s) for this cycle only.
      UPDATE public.campground_review_flags AS f
      SET status = 'dismissed'
      WHERE f.review_id = p_review_id
        AND f.status = 'open'
        AND f.source = 'owner_hide_audit';

      IF v_caller_elevated THEN
        -- Support admin judged the hide: dismiss actioned reports so a later
        -- owner hide→unhide cycle cannot reopen them onto the queue.
        UPDATE public.campground_review_flags AS f
        SET status = 'dismissed'
        WHERE f.review_id = p_review_id
          AND f.status = 'actioned'
          AND f.source = 'report';
      ELSE
        -- Owner unhide: drop the owner's own prior report (they just
        -- signaled the review is fine).
        UPDATE public.campground_review_flags AS f
        SET status = 'dismissed'
        WHERE f.review_id = p_review_id
          AND f.status = 'actioned'
          AND f.source = 'report'
          AND f.reporter_id = v_uid;

        -- Reopen other reporters' actioned reports filed after the last
        -- edit and at/before this hide (exclude stale pre-edit reports).
        UPDATE public.campground_review_flags AS f
        SET status = 'open'
        WHERE f.review_id = p_review_id
          AND f.status = 'actioned'
          AND f.source = 'report'
          AND f.reporter_id IS DISTINCT FROM v_uid
          AND f.created_at <= v_hidden_at
          AND (
            v_edited_at IS NULL
            OR (
              v_edited_at <= v_hidden_at
              AND f.created_at > v_edited_at
            )
          );
      END IF;
    END IF;

    PERFORM set_config('campy.review_moderate', '', true);
  END IF;

  RETURN p_review_id;
END;
$$;


--
-- Name: FUNCTION set_campground_review_hidden(p_review_id uuid, p_hide boolean, p_reason text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.set_campground_review_hidden(p_review_id uuid, p_hide boolean, p_reason text) IS 'Hide/unhide for park owner / admin / platform_admin (#103/#115/L2.4/#117/#119/#103d/#124/L2.4a/#127). Hide requires a non-empty reason. Non-elevated unhide is uid-based (V1). Elevated stamp → cannot_unhide_elevated_hide; other hider → cannot_unhide_others_hide. Elevated unhide stamps elevated_unhide_at; elevated hide clears it (reverses keep-visible approval). Non-elevated hide blocked while stamp set via _campy_owner_hide_blocked (DETAIL cannot_hide_elevated_unhide) until guest edits. Preserve hide_rate_limited / scoped reopen / elevated dismiss.';


--
-- Name: set_campground_review_owner_reply(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_campground_review_owner_reply(p_review_id uuid, p_reply text DEFAULT NULL::text) RETURNS TABLE(id uuid, campground_id uuid)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_campground_id uuid;
  v_booking_confirmed boolean;
  v_reply text;
  v_updated integer;
BEGIN
  IF v_uid IS NULL OR NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'set_campground_review_owner_reply requires live authenticated user'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.campground_id, r.booking_confirmed
    INTO v_campground_id, v_booking_confirmed
  FROM public.campground_reviews AS r
  WHERE r.id = p_review_id
  FOR UPDATE;

  IF v_campground_id IS NULL THEN
    RAISE EXCEPTION 'set_campground_review_owner_reply review not found'
      USING ERRCODE = 'P0002';
  END IF;

  -- V1: park owner only. admin/platform_admin reply-as-park deferred (#103).
  IF NOT public.is_campground_park_owner(v_campground_id) THEN
    RAISE EXCEPTION 'set_campground_review_owner_reply permission denied'
      USING ERRCODE = '42501';
  END IF;

  IF NOT v_booking_confirmed THEN
    RAISE EXCEPTION 'set_campground_review_owner_reply booking not confirmed'
      USING ERRCODE = 'U0005',
            DETAIL = 'not_confirmed';
  END IF;

  v_reply := public._campy_normalize_owner_reply(p_reply);

  PERFORM set_config('campy.review_owner_reply', '1', true);

  IF v_reply IS NULL THEN
    UPDATE public.campground_reviews AS r
    SET
      owner_reply = NULL,
      owner_replied_at = NULL,
      owner_replied_by = NULL,
      updated_at = now()
    WHERE r.id = p_review_id;
  ELSE
    UPDATE public.campground_reviews AS r
    SET
      owner_reply = v_reply,
      owner_replied_at = now(),
      owner_replied_by = v_uid,
      updated_at = now()
    WHERE r.id = p_review_id;
  END IF;

  GET DIAGNOSTICS v_updated = ROW_COUNT;

  PERFORM set_config('campy.review_owner_reply', '', true);

  IF v_updated = 0 THEN
    RAISE EXCEPTION 'set_campground_review_owner_reply review not found'
      USING ERRCODE = 'P0002';
  END IF;

  RETURN QUERY SELECT p_review_id, v_campground_id;
END;
$$;


--
-- Name: FUNCTION set_campground_review_owner_reply(p_review_id uuid, p_reply text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.set_campground_review_owner_reply(p_review_id uuid, p_reply text) IS 'Set/clear one public owner_reply (#103 L2.5 / #118). Park owner only (campgrounds.owner_id); admin/platform_admin reply-as-park deferred. Requires booking_confirmed. Returns (id, campground_id). Hidden reviews allowed (not yet guest-visible until unhide). Unicode-space-safe. SECURITY DEFINER + campy.review_owner_reply GUC.';


--
-- Name: set_user_role(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_user_role(p_user_id uuid, p_role_code text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE
  new_role_id integer;
  has_updated_at boolean;
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'platform_admin required'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.id
  INTO new_role_id
  FROM public.user_roles AS r
  WHERE r.code = p_role_code
  LIMIT 1;

  IF new_role_id IS NULL THEN
    RAISE EXCEPTION 'unknown role_code: %', p_role_code
      USING ERRCODE = '22023';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns AS c
    WHERE c.table_schema = 'public'
      AND c.table_name = 'profiles'
      AND c.column_name = 'updated_at'
  )
  INTO has_updated_at;

  IF has_updated_at THEN
    EXECUTE
      'UPDATE public.profiles SET role_id = $1, updated_at = now() WHERE id = $2'
      USING new_role_id, p_user_id;
  ELSE
    UPDATE public.profiles AS p
    SET role_id = new_role_id
    WHERE p.id = p_user_id;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'profile not found: %', p_user_id
      USING ERRCODE = 'P0002';
  END IF;
END;
$_$;


--
-- Name: FUNCTION set_user_role(p_user_id uuid, p_role_code text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.set_user_role(p_user_id uuid, p_role_code text) IS 'platform_admin-only: set profiles.role_id by user_roles.code. Prefer this over PostgREST PATCH (own-only SELECT would filter other rows). Sets updated_at only if that column exists. Last-admin guard lives in restrict_profile_role_id_change trigger.';


--
-- Name: simulate_booking_payment(uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.simulate_booking_payment(p_booking_id uuid, p_success boolean) RETURNS TABLE(id uuid, user_id uuid, site_id uuid, check_in date, check_out date, nights integer, total_price numeric, status_id integer, status_name text, hold_expires_at timestamp with time zone, pending_since timestamp with time zone, created_at timestamp with time zone, updated_at timestamp with time zone, outcome text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_pending integer;
  v_confirmed integer;
  v_cancelled integer;
  v_row public.bookings%ROWTYPE;
  v_status_name text;
  v_outcome text;
BEGIN
  IF NOT public._campy_is_trusted_profile_writer() THEN
    RAISE EXCEPTION 'simulate_booking_payment: service_role only'
      USING ERRCODE = '42501';
  END IF;

  IF p_booking_id IS NULL OR p_success IS NULL THEN
    RAISE EXCEPTION 'simulate_booking_payment: booking id and success required'
      USING ERRCODE = '22023',
            DETAIL = 'invalid_args';
  END IF;

  v_pending := public._campy_booking_status_id('pending');
  v_confirmed := public._campy_booking_status_id('confirmed');
  v_cancelled := public._campy_booking_status_id('cancelled');
  IF v_pending IS NULL OR v_confirmed IS NULL OR v_cancelled IS NULL THEN
    RAISE EXCEPTION 'booking_statuses missing pending/confirmed/cancelled'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT b.*
  INTO v_row
  FROM public.bookings AS b
  WHERE b.id = p_booking_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'simulate_booking_payment: booking not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF NOT public._campy_profile_is_live(v_row.user_id) THEN
    RAISE EXCEPTION 'simulate_booking_payment: guest profile soft-deleted'
      USING ERRCODE = 'U0001';
  END IF;

  IF v_row.status_id IS DISTINCT FROM v_pending THEN
    RAISE EXCEPTION 'simulate_booking_payment: booking not pending'
      USING ERRCODE = '22023',
            DETAIL = 'not_pending';
  END IF;

  IF v_row.hold_expires_at IS NOT NULL
     AND v_row.hold_expires_at <= clock_timestamp() THEN
    UPDATE public.bookings AS b
    SET
      status_id = v_cancelled,
      hold_expires_at = NULL,
      updated_at = clock_timestamp()
    WHERE b.id = v_row.id
    RETURNING b.* INTO v_row;

    RETURN QUERY
    SELECT
      v_row.id,
      v_row.user_id,
      v_row.site_id,
      v_row.check_in,
      v_row.check_out,
      v_row.nights,
      v_row.total_price,
      v_row.status_id,
      'cancelled'::text,
      v_row.hold_expires_at,
      v_row.pending_since,
      v_row.created_at,
      v_row.updated_at,
      'hold_expired'::text;
    RETURN;
  END IF;

  IF p_success THEN
    UPDATE public.bookings AS b
    SET
      status_id = v_confirmed,
      hold_expires_at = NULL,
      updated_at = clock_timestamp()
    WHERE b.id = v_row.id
    RETURNING b.* INTO v_row;
    v_status_name := 'confirmed';
    v_outcome := 'confirmed';
  ELSE
    UPDATE public.bookings AS b
    SET
      status_id = v_cancelled,
      hold_expires_at = NULL,
      updated_at = clock_timestamp()
    WHERE b.id = v_row.id
    RETURNING b.* INTO v_row;
    v_status_name := 'cancelled';
    v_outcome := 'payment_failed';
  END IF;

  RETURN QUERY
  SELECT
    v_row.id,
    v_row.user_id,
    v_row.site_id,
    v_row.check_in,
    v_row.check_out,
    v_row.nights,
    v_row.total_price,
    v_row.status_id,
    v_status_name,
    v_row.hold_expires_at,
    v_row.pending_since,
    v_row.created_at,
    v_row.updated_at,
    v_outcome;
END;
$$;


--
-- Name: FUNCTION simulate_booking_payment(p_booking_id uuid, p_success boolean); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.simulate_booking_payment(p_booking_id uuid, p_success boolean) IS 'D5 Phase F Stripe stub — service_role only. Returns outcome confirmed|payment_failed|hold_expired. Requires CAMPY_SIMULATED_PAYMENTS=1 in the app. Remove in Phase F.';


--
-- Name: site_availability_blocks_before_write(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.site_availability_blocks_before_write() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Always stamp caller; service_role / no JWT → NULL (system).
    NEW.created_by := (SELECT auth.uid());
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  NEW.created_by := OLD.created_by;
  NEW.created_at := OLD.created_at;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION site_availability_blocks_before_write(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.site_availability_blocks_before_write() IS 'BEFORE INSERT/UPDATE: stamp created_by from auth.uid() (always on INSERT; #86); preserve created_*; refresh updated_at. SECURITY INVOKER.';


--
-- Name: site_availability_blocks_refuse_live_bookings(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.site_availability_blocks_refuse_live_bookings() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_pending int;
  v_confirmed int;
BEGIN
  PERFORM public._campy_lock_site_availability(NEW.site_id);

  v_pending := public._campy_booking_status_id('pending');
  v_confirmed := public._campy_booking_status_id('confirmed');

  IF EXISTS (
    SELECT 1
    FROM public.bookings AS b
    WHERE b.site_id = NEW.site_id
      AND b.status_id IN (v_pending, v_confirmed)
      AND daterange(b.check_in, b.check_out, '[)')
          && daterange(NEW.starts_on, NEW.ends_on, '[)')
  ) THEN
    RAISE EXCEPTION
      'site_availability_blocks overlaps pending/confirmed booking'
      USING ERRCODE = 'U0003',
            HINT = 'Cancel or adjust overlapping bookings before blocking these nights.';
  END IF;

  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION site_availability_blocks_refuse_live_bookings(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.site_availability_blocks_refuse_live_bookings() IS 'BEFORE INSERT/UPDATE on site_availability_blocks: refuse ranges that overlap pending/confirmed bookings (U0003 → DB_AVAILABILITY_BLOCK_HAS_BOOKINGS). Takes _campy_lock_site_availability (#86).';


--
-- Name: site_dates_blocked(uuid, date, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.site_dates_blocked(p_site_id uuid, p_check_in date, p_check_out date) RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  IF p_site_id IS NULL
     OR p_check_in IS NULL
     OR p_check_out IS NULL
     OR p_check_out <= p_check_in THEN
    -- Fail closed: invalid stay must not read as "available".
    RETURN true;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.site_availability_blocks AS b
    WHERE b.site_id = p_site_id
      AND daterange(b.starts_on, b.ends_on, '[)')
          && daterange(p_check_in, p_check_out, '[)')
  );
END;
$$;


--
-- Name: FUNCTION site_dates_blocked(p_site_id uuid, p_check_in date, p_check_out date); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.site_dates_blocked(p_site_id uuid, p_check_in date, p_check_out date) IS 'True when a block overlaps [p_check_in, p_check_out), OR when args are invalid (fail closed — #86). service_role / SECURITY DEFINER callers only (not granted to authenticated; avoids RLS bypass). D5: call inside definer RPC after _campy_lock_site_availability. D7: prefer set-based NOT EXISTS on site_availability_blocks inside the search RPC (inlinable GiST), not this helper per row.';


--
-- Name: site_effective_nightly_price(numeric, jsonb, date, date, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.site_effective_nightly_price(p_base numeric, p_rules jsonb, p_check_in date DEFAULT NULL::date, p_check_out date DEFAULT NULL::date, p_guests integer DEFAULT NULL::integer) RETURNS numeric
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE
  v_price numeric;
  v_surcharge numeric;
  v_candidate numeric;
  v_cap numeric := 100000;
  v_nights integer;
  v_total numeric;
BEGIN
  IF p_base IS NULL OR p_base < 0 THEN
    RETURN NULL;
  END IF;

  IF p_check_in IS NULL AND p_check_out IS NULL THEN
    v_price := round(p_base, 2);
    v_surcharge := public.site_per_person_surcharge(p_rules, p_guests);
    IF v_surcharge > 0 THEN
      v_candidate := round(v_price + v_surcharge, 2);
      IF v_candidate > v_cap THEN
        v_candidate := v_cap;
      END IF;
      IF v_candidate > 0 THEN
        RETURN v_candidate;
      END IF;
    END IF;
    RETURN v_price;
  END IF;

  IF p_check_in IS NULL OR p_check_out IS NULL OR p_check_out <= p_check_in
     OR (p_check_out - p_check_in) > public.booking_max_nights() THEN
    RETURN NULL;
  END IF;

  IF p_rules IS NULL
     OR jsonb_typeof(p_rules) IS DISTINCT FROM 'object'
     OR p_rules = '{}'::jsonb THEN
    RETURN round(p_base, 2);
  END IF;

  v_nights := (p_check_out - p_check_in);
  v_total := public.site_stay_total_price(
    p_base, p_rules, p_check_in, p_check_out, p_guests
  );
  IF v_total IS NULL OR v_nights < 1 THEN
    RETURN NULL;
  END IF;
  RETURN round(v_total / v_nights, 2);
END;
$$;


--
-- Name: FUNCTION site_effective_nightly_price(p_base numeric, p_rules jsonb, p_check_in date, p_check_out date, p_guests integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.site_effective_nightly_price(p_base numeric, p_rules jsonb, p_check_in date, p_check_out date, p_guests integer) IS 'Average nightly for stay window; undated = base + site_per_person_surcharge.';


--
-- Name: site_per_person_surcharge(jsonb, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.site_per_person_surcharge(p_rules jsonb, p_guests integer) RETURNS numeric
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE
  v_guests integer;
  v_key text;
  v_per jsonb;
  v_amount numeric;
  v_included_num numeric;
  v_included integer;
  v_extra integer;
  v_min integer := public.guest_count_min();
  v_max integer := public.guest_count_max();
BEGIN
  IF p_guests IS NULL OR p_guests < v_min OR p_guests > v_max THEN
    RETURN 0;
  END IF;
  v_guests := p_guests;

  IF p_rules IS NULL
     OR jsonb_typeof(p_rules) IS DISTINCT FROM 'object'
     OR p_rules = '{}'::jsonb THEN
    RETURN 0;
  END IF;

  FOREACH v_key IN ARRAY ARRAY['perPerson', 'per_person', 'per-person']
  LOOP
    IF NOT (p_rules ? v_key) THEN
      CONTINUE;
    END IF;
    v_per := p_rules -> v_key;
    IF jsonb_typeof(v_per) IS DISTINCT FROM 'object' THEN
      CONTINUE;
    END IF;

    v_amount := NULL;
    BEGIN
      v_amount := NULLIF(v_per ->> 'amount', '')::numeric;
    EXCEPTION
      WHEN others THEN
        v_amount := NULL;
    END;
    -- TS positiveFinite: reject <=0, NaN, ±Infinity (NaN fails both <=0 and >0).
    IF v_amount IS NULL
       OR v_amount <= 0
       OR v_amount = 'NaN'::numeric
       OR v_amount = 'Infinity'::numeric
       OR v_amount = '-Infinity'::numeric THEN
      CONTINUE;
    END IF;

    v_included_num := NULL;
    BEGIN
      v_included_num := NULLIF(v_per ->> 'included', '')::numeric;
    EXCEPTION
      WHEN others THEN
        v_included_num := NULL;
    END;
    IF v_included_num IS NULL
       OR v_included_num < 0
       OR v_included_num = 'NaN'::numeric
       OR v_included_num = 'Infinity'::numeric
       OR v_included_num = '-Infinity'::numeric THEN
      v_included := 0;
    ELSIF v_included_num > v_max THEN
      v_included := v_max;
    ELSE
      v_included := floor(v_included_num)::integer;
    END IF;

    v_extra := GREATEST(0, v_guests - v_included);
    IF v_extra = 0 THEN
      RETURN 0;
    END IF;
    RETURN round(v_extra * v_amount, 2);
  END LOOP;

  RETURN 0;
END;
$$;


--
-- Name: FUNCTION site_per_person_surcharge(p_rules jsonb, p_guests integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.site_per_person_surcharge(p_rules jsonb, p_guests integer) IS 'Extra nightly amount from perPerson/per_person/per-person when guests set. First usable finite amount (>0, not NaN/±Infinity); included clamped to [0, guest_count_max()]. 0 when N/A. Keep TS positiveFinite in sync.';


--
-- Name: site_price_for_night(numeric, jsonb, date, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.site_price_for_night(p_base numeric, p_rules jsonb, p_night date, p_guests integer DEFAULT NULL::integer) RETURNS numeric
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $_$
DECLARE
  v_price numeric;
  v_md integer;
  v_seasons jsonb;
  v_item jsonb;
  v_start text;
  v_end text;
  v_start_md integer;
  v_end_md integer;
  v_amount numeric;
  v_mult numeric;
  v_candidate numeric;
  v_weekend jsonb;
  v_iso_dow integer;
  v_cap numeric := 100000;
  v_surcharge numeric;
BEGIN
  IF p_base IS NULL OR p_base < 0 OR p_night IS NULL THEN
    RETURN NULL;
  END IF;

  v_price := round(p_base, 2);

  IF p_rules IS NULL
     OR jsonb_typeof(p_rules) IS DISTINCT FROM 'object'
     OR p_rules = '{}'::jsonb THEN
    RETURN v_price;
  END IF;

  v_md := (EXTRACT(MONTH FROM p_night)::integer * 100)
    + EXTRACT(DAY FROM p_night)::integer;

  IF (p_rules ? 'seasons')
     AND jsonb_typeof(p_rules -> 'seasons') IS DISTINCT FROM 'null' THEN
    v_seasons := p_rules -> 'seasons';
  ELSE
    v_seasons := p_rules -> 'season';
  END IF;

  IF v_seasons IS NOT NULL THEN
    IF jsonb_typeof(v_seasons) = 'object' THEN
      v_seasons := jsonb_build_array(v_seasons);
    END IF;
    IF jsonb_typeof(v_seasons) = 'array' THEN
      FOR v_item IN SELECT value FROM jsonb_array_elements(v_seasons)
      LOOP
        IF jsonb_typeof(v_item) IS DISTINCT FROM 'object' THEN
          CONTINUE;
        END IF;
        v_start := nullif(btrim(v_item ->> 'start'), '');
        v_end := nullif(btrim(v_item ->> 'end'), '');
        IF v_start IS NULL OR v_end IS NULL
           OR v_start !~ '^\d{2}-\d{2}$'
           OR v_end !~ '^\d{2}-\d{2}$' THEN
          CONTINUE;
        END IF;
        BEGIN
          PERFORM to_date('2000-' || v_start, 'YYYY-MM-DD');
          PERFORM to_date('2000-' || v_end, 'YYYY-MM-DD');
        EXCEPTION
          WHEN others THEN
            CONTINUE;
        END;
        v_start_md := (substring(v_start from 1 for 2)::integer * 100)
          + substring(v_start from 4 for 2)::integer;
        v_end_md := (substring(v_end from 1 for 2)::integer * 100)
          + substring(v_end from 4 for 2)::integer;

        IF NOT (
          (v_md = 229 AND v_end_md = 228
            AND (
              (v_start_md <= v_end_md AND v_start_md <= 229)
              OR v_start_md > v_end_md
            ))
          OR (v_start_md <= v_end_md AND v_md BETWEEN v_start_md AND v_end_md)
          OR (v_start_md > v_end_md
              AND (v_md >= v_start_md OR v_md <= v_end_md))
        ) THEN
          CONTINUE;
        END IF;

        v_amount := NULL;
        v_mult := NULL;
        BEGIN
          v_amount := NULLIF(v_item ->> 'amount', '')::numeric;
        EXCEPTION
          WHEN others THEN
            v_amount := NULL;
        END;
        BEGIN
          v_mult := NULLIF(v_item ->> 'multiplier', '')::numeric;
        EXCEPTION
          WHEN others THEN
            v_mult := NULL;
        END;

        IF (v_amount IS NULL OR v_amount <= 0)
           AND (v_mult IS NULL OR v_mult <= 0) THEN
          CONTINUE;
        END IF;

        IF v_amount IS NOT NULL AND v_amount > 0 THEN
          v_candidate := round(v_amount, 2);
        ELSE
          v_candidate := round(v_price * v_mult, 2);
        END IF;

        IF v_candidate > 0 AND v_candidate <= v_cap THEN
          v_price := v_candidate;
          EXIT;
        END IF;
      END LOOP;
    END IF;
  END IF;

  v_weekend := p_rules -> 'weekend';
  IF v_weekend IS NOT NULL AND jsonb_typeof(v_weekend) = 'object' THEN
    v_iso_dow := EXTRACT(ISODOW FROM p_night)::integer;
    IF v_iso_dow IN (5, 6) THEN
      v_amount := NULL;
      v_mult := NULL;
      BEGIN
        v_amount := NULLIF(v_weekend ->> 'amount', '')::numeric;
      EXCEPTION
        WHEN others THEN
          v_amount := NULL;
      END;
      BEGIN
        v_mult := NULLIF(v_weekend ->> 'multiplier', '')::numeric;
      EXCEPTION
        WHEN others THEN
          v_mult := NULL;
      END;
      IF v_amount IS NOT NULL AND v_amount > 0 THEN
        v_candidate := round(v_amount, 2);
      ELSIF v_mult IS NOT NULL AND v_mult > 0 THEN
        v_candidate := round(v_price * v_mult, 2);
      ELSE
        v_candidate := NULL;
      END IF;
      IF v_candidate IS NOT NULL
         AND v_candidate > 0
         AND v_candidate <= v_cap THEN
        v_price := v_candidate;
      END IF;
    END IF;
  END IF;

  v_surcharge := public.site_per_person_surcharge(p_rules, p_guests);
  IF v_surcharge > 0 THEN
    v_candidate := round(v_price + v_surcharge, 2);
    IF v_candidate > v_cap THEN
      v_candidate := v_cap;
    END IF;
    IF v_candidate > 0 THEN
      v_price := v_candidate;
    END IF;
  END IF;

  RETURN v_price;
END;
$_$;


--
-- Name: FUNCTION site_price_for_night(p_base numeric, p_rules jsonb, p_night date, p_guests integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.site_price_for_night(p_base numeric, p_rules jsonb, p_night date, p_guests integer) IS 'Nightly price from base + weekend/season + optional per-person surcharge. Per-person via site_per_person_surcharge; over-cap surcharge clamps to 100000. Keep TS site-effective-price in sync.';


--
-- Name: site_pricing_rules_has_per_person(jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.site_pricing_rules_has_per_person(p_rules jsonb) RETURNS boolean
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE
  v_key text;
  v_per jsonb;
  v_amount numeric;
BEGIN
  IF p_rules IS NULL
     OR jsonb_typeof(p_rules) IS DISTINCT FROM 'object' THEN
    RETURN false;
  END IF;
  FOREACH v_key IN ARRAY ARRAY['perPerson', 'per_person', 'per-person']
  LOOP
    IF NOT (p_rules ? v_key) THEN
      CONTINUE;
    END IF;
    v_per := p_rules -> v_key;
    IF jsonb_typeof(v_per) IS DISTINCT FROM 'object' THEN
      CONTINUE;
    END IF;
    BEGIN
      v_amount := NULLIF(v_per ->> 'amount', '')::numeric;
    EXCEPTION
      WHEN others THEN
        v_amount := NULL;
    END;
    IF v_amount IS NOT NULL
       AND v_amount > 0
       AND v_amount IS DISTINCT FROM 'NaN'::numeric
       AND v_amount IS DISTINCT FROM 'Infinity'::numeric
       AND v_amount IS DISTINCT FROM '-Infinity'::numeric THEN
      RETURN true;
    END IF;
  END LOOP;
  RETURN false;
END;
$$;


--
-- Name: FUNCTION site_pricing_rules_has_per_person(p_rules jsonb); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.site_pricing_rules_has_per_person(p_rules jsonb) IS 'True when pricing_rules has a usable finite per-person amount (any alias).';


--
-- Name: site_stay_total_price(numeric, jsonb, date, date, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.site_stay_total_price(p_base numeric, p_rules jsonb, p_check_in date, p_check_out date, p_guests integer DEFAULT NULL::integer) RETURNS numeric
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT CASE
    WHEN p_base IS NULL OR p_base < 0
      OR p_check_in IS NULL OR p_check_out IS NULL
      OR p_check_out <= p_check_in
      OR (p_check_out - p_check_in) > public.booking_max_nights()
      THEN NULL
    ELSE (
      SELECT round(
        sum(public.site_price_for_night(p_base, p_rules, d::date, p_guests)),
        2
      )
      FROM generate_series(p_check_in, p_check_out - 1, interval '1 day') AS d
    )
  END;
$$;


--
-- Name: FUNCTION site_stay_total_price(p_base numeric, p_rules jsonb, p_check_in date, p_check_out date, p_guests integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.site_stay_total_price(p_base numeric, p_rules jsonb, p_check_in date, p_check_out date, p_guests integer) IS 'Sum of site_price_for_night over half-open [check_in, check_out). Optional p_guests for per-person. NULL when window invalid or longer than booking_max_nights() (anon DoS guard).';


--
-- Name: site_types_enforce_sites_compatible(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.site_types_enforce_sites_compatible() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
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


--
-- Name: FUNCTION site_types_enforce_sites_compatible(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.site_types_enforce_sites_compatible() IS 'BEFORE UPDATE of behaviour flags: refuse flips that leave existing sites invalid under sites_enforce_type_attributes (#67 / #78 review).';


--
-- Name: sites_enforce_type_attributes(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sites_enforce_type_attributes() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  site_code text;
  type_is_lodging boolean;
  type_requires_max_rig boolean;
  type_allows_driveway boolean;
BEGIN
  SELECT
    st.code,
    st.is_lodging,
    st.requires_max_rig,
    st.allows_driveway
  INTO
    site_code,
    type_is_lodging,
    type_requires_max_rig,
    type_allows_driveway
  FROM public.site_types AS st
  WHERE st.id = NEW.site_type_id;

  IF site_code IS NULL THEN
    RAISE EXCEPTION
      'unknown site_type_id %',
      NEW.site_type_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF type_is_lodging THEN
    IF NEW.max_rig_length IS NOT NULL THEN
      RAISE EXCEPTION
        'max_rig_length must be null for lodging site types (site_type_id %)',
        NEW.site_type_id
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF type_requires_max_rig THEN
    IF NEW.max_rig_length IS NULL OR NEW.max_rig_length <= 0 THEN
      RAISE EXCEPTION
        'max_rig_length must be > 0 for site type % (site_type_id %)',
        site_code,
        NEW.site_type_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF NOT type_allows_driveway THEN
    IF NEW.driveway_type IS NOT NULL THEN
      RAISE EXCEPTION
        'driveway_type must be null when site type disallows driveway (site_type_id %)',
        NEW.site_type_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION sites_enforce_type_attributes(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.sites_enforce_type_attributes() IS 'BEFORE INSERT/UPDATE: lodging → null max_rig; requires_max_rig → max_rig > 0; !allows_driveway → null driveway. Reads site_types columns (#67).';


--
-- Name: sites_lock_campground_for_currency(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sites_lock_campground_for_currency() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.campground_id IS NOT DISTINCT FROM OLD.campground_id THEN
    RETURN NEW;
  END IF;

  PERFORM 1
  FROM public.campgrounds AS c
  WHERE c.id = NEW.campground_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'campground % not found for site write', NEW.campground_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION sites_lock_campground_for_currency(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.sites_lock_campground_for_currency() IS 'BEFORE INSERT OR UPDATE OF campground_id on sites: FOR UPDATE parent park vs currency lock (#52).';


--
-- Name: suggest_campgrounds(text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.suggest_campgrounds(q text, result_limit integer DEFAULT 8) RETURNS TABLE(id uuid, name text, city text, province text)
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE
  v_lim integer;
BEGIN
  PERFORM public.campground_search_prepare();
  v_lim := least(greatest(coalesce(result_limit, 8), 1), 20);

  RETURN QUERY
  WITH params AS (
    SELECT
      nullif(left(btrim(coalesce(suggest_campgrounds.q, '')), 100), '') AS q_raw,
      nullif(
        replace(
          replace(
            replace(
              left(btrim(coalesce(suggest_campgrounds.q, '')), 100),
              '\',
              '\\'
            ),
            '%',
            '\%'
          ),
          '_',
          '\_'
        ),
        ''
      ) AS q_pat
  )
  SELECT
    c.id,
    c.name,
    c.city,
    c.province
  FROM public.campgrounds AS c
  CROSS JOIN params AS p
  WHERE c.active = true
    AND p.q_pat IS NOT NULL
    AND char_length(p.q_raw) >= 3
    AND public.campground_text_matches(c.name, c.city, c.province, p.q_pat, p.q_raw)
  ORDER BY
    extensions.word_similarity(
      public.immutable_unaccent(p.q_raw),
      public.immutable_unaccent(c.name)
    ) DESC,
    c.name ASC,
    c.id ASC
  LIMIT v_lim;
END;
$$;


--
-- Name: FUNCTION suggest_campgrounds(q text, result_limit integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.suggest_campgrounds(q text, result_limit integer) IS 'Guest autocomplete: active campgrounds by unaccent/<% ; LIMIT 1–20 (#24).';


--
-- Name: sync_email_on_update(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sync_email_on_update() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  IF NEW.email IS NOT DISTINCT FROM OLD.email THEN
    RETURN NEW;
  END IF;

  UPDATE public.profiles AS p
  SET email = public._campy_normalize_profile_email(NEW.id, NEW.email)
  WHERE p.id = NEW.id
    AND p.deleted_at IS NULL;

  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION sync_email_on_update(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.sync_email_on_update() IS 'AFTER UPDATE OF email ON auth.users: sync profiles.email unless soft-deleted (#80).';


--
-- Name: update_timestamp(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_timestamp() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;


--
-- Name: amenities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.amenities (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    code text NOT NULL,
    category_id integer NOT NULL,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: amenity_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.amenity_categories (
    id integer NOT NULL,
    code text NOT NULL
);


--
-- Name: amenity_categories_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.amenity_categories_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: amenity_categories_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.amenity_categories_id_seq OWNED BY public.amenity_categories.id;


--
-- Name: booking_statuses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.booking_statuses (
    id integer NOT NULL,
    name text NOT NULL
);


--
-- Name: TABLE booking_statuses; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.booking_statuses IS 'Lookup: pending | confirmed | cancelled | refunded. bookings_no_overlap EXCLUDE (#80) bakes pending+confirmed ids at migration time — rebuild that constraint when adding statuses that should block dates. search_private.site_stay_is_free (D8) also hard-codes pending=1 / confirmed=2 for the same partial predicate; update that helper (and its migration guard) when those ids change. Pending holds expire via hold_expires_at + cancel_expired_booking_holds (#82).';


--
-- Name: booking_statuses_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.booking_statuses_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: booking_statuses_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.booking_statuses_id_seq OWNED BY public.booking_statuses.id;


--
-- Name: bookings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bookings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    site_id uuid NOT NULL,
    check_in date NOT NULL,
    check_out date NOT NULL,
    nights integer GENERATED ALWAYS AS ((check_out - check_in)) STORED,
    total_price numeric(10,2) NOT NULL,
    status_id integer NOT NULL,
    stripe_payment_intent_id text,
    stripe_charge_id text,
    commission_amount numeric(8,2),
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    hold_expires_at timestamp with time zone,
    pending_since timestamp with time zone,
    confirmation_email_sent_at timestamp with time zone,
    confirmation_email_claimed_at timestamp with time zone,
    confirmation_locale text,
    guest_count smallint,
    confirmation_email_attempt_count integer DEFAULT 0 NOT NULL,
    confirmation_email_last_error text,
    confirmation_email_last_attempt_at timestamp with time zone,
    CONSTRAINT bookings_confirmation_email_attempt_count_check CHECK ((confirmation_email_attempt_count >= 0)),
    CONSTRAINT bookings_confirmation_locale_check CHECK (((confirmation_locale IS NULL) OR (confirmation_locale = ANY (ARRAY['en-CA'::text, 'fr-CA'::text])))),
    CONSTRAINT bookings_dates_chk CHECK ((check_out > check_in)),
    CONSTRAINT bookings_guest_count_range CHECK (((guest_count IS NULL) OR ((guest_count >= public.guest_count_min()) AND (guest_count <= public.guest_count_max()))))
);


--
-- Name: TABLE bookings; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.bookings IS 'Guest reservations. RLS (#55): own-row / park-owner / platform_admin SELECT; anon revoked; no client write grants — use create_booking / simulate_booking_payment (D5). Overlap EXCLUDE pending/confirmed (#80). Pending hold TTL + sweeper (#82). Availability blocks (#86). FK user_id → profiles ON DELETE RESTRICT — anonymize, do not hard-delete.';


--
-- Name: COLUMN bookings.user_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.user_id IS 'Guest who made the booking. NOT NULL; FK → profiles(id) ON DELETE RESTRICT (#55/#80). Hard-delete blocked; use anonymize_profile_for_deletion.';


--
-- Name: COLUMN bookings.hold_expires_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.hold_expires_at IS 'Pending hold expiry (#82). Set by create RPC (or stubbed by trigger to now()+30min while RPC is absent). NULL for non-pending. Sweeper cancels when hold_expires_at <= now().';


--
-- Name: COLUMN bookings.pending_since; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.pending_since IS 'When this row last entered pending (#82/#83). Set by bookings_pending_hold_guard on INSERT / status → pending; cleared when leaving pending. Stay-pending clamp uses pending_since + 2h (not created_at) so re-opened holds keep a full window.';


--
-- Name: COLUMN bookings.confirmation_email_sent_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.confirmation_email_sent_at IS 'D7: set by send-booking-confirmation Edge Function after Resend accepts the email. NULL = not sent (or skipped). Not granted to authenticated.';


--
-- Name: COLUMN bookings.confirmation_email_claimed_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.confirmation_email_claimed_at IS 'D7: set when send-booking-confirmation claims a send attempt (stale after 5m). Server-owned.';


--
-- Name: COLUMN bookings.confirmation_locale; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.confirmation_locale IS 'D7: en-CA|fr-CA stamped at confirm (UI locale). Edge Function prefers this over invoke body. Server-owned.';


--
-- Name: COLUMN bookings.guest_count; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.guest_count IS 'Party size used for per-person pricing at create_booking (A23/#97). NULL when no per-person rules / not provided. Range guest_count_min()..guest_count_max().';


--
-- Name: COLUMN bookings.confirmation_email_attempt_count; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.confirmation_email_attempt_count IS '#93: counted failed confirmation-email sends (excludes resend_not_configured soft skips). Cap stops the sweeper. Server-owned.';


--
-- Name: COLUMN bookings.confirmation_email_last_error; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.confirmation_email_last_error IS '#93: last confirmation-email failure / skip reason (e.g. resend_not_configured, resend_failed, no_email). Cleared by record_confirmation_email_outcome(success) / Edge Function on successful send. Server-owned.';


--
-- Name: COLUMN bookings.confirmation_email_last_attempt_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.confirmation_email_last_attempt_at IS '#93: when the app last invoked send-booking-confirmation for this row (success or failure). Used for sweeper backoff. Server-owned.';


--
-- Name: CONSTRAINT bookings_dates_chk ON bookings; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON CONSTRAINT bookings_dates_chk ON public.bookings IS 'Stay must be at least one night. Overlap guarded by bookings_no_overlap (#80).';


--
-- Name: campground_amenities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.campground_amenities (
    campground_id uuid NOT NULL,
    amenity_id uuid NOT NULL
);


--
-- Name: campground_bookmarks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.campground_bookmarks (
    user_id uuid NOT NULL,
    campground_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: TABLE campground_bookmarks; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.campground_bookmarks IS 'Guest-saved campgrounds (B6). Own-row RLS; CASCADE on profile/campground delete.';


--
-- Name: COLUMN campground_bookmarks.user_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_bookmarks.user_id IS 'Guest who saved the park. FK → profiles(id) ON DELETE CASCADE.';


--
-- Name: COLUMN campground_bookmarks.campground_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_bookmarks.campground_id IS 'Saved park. FK → campgrounds(id) ON DELETE CASCADE.';


--
-- Name: COLUMN campground_bookmarks.created_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_bookmarks.created_at IS 'When the guest bookmarked the park.';


--
-- Name: campground_review_flags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.campground_review_flags (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    review_id uuid NOT NULL,
    reporter_id uuid NOT NULL,
    reason text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    is_owner_flag boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    source text DEFAULT 'report'::text NOT NULL,
    CONSTRAINT campground_review_flags_reason_chk CHECK (((reason = btrim(reason)) AND (char_length(reason) >= 1) AND (char_length(reason) <= 500) AND (reason !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'::text))),
    CONSTRAINT campground_review_flags_source_chk CHECK ((source = ANY (ARRAY['report'::text, 'owner_hide_audit'::text]))),
    CONSTRAINT campground_review_flags_status_chk CHECK ((status = ANY (ARRAY['open'::text, 'dismissed'::text, 'actioned'::text])))
);


--
-- Name: TABLE campground_review_flags; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.campground_review_flags IS 'Guest/owner reports + owner-hide audit rows on campground reviews (#103/#115/#117/#119). One report per reporter per review (partial unique on source=report); owner_hide_audit rows append across hide cycles. Support queue list_open_flagged_campground_reviews returns actioned source=report flags with created_at <= review.hidden_at (capped) when the review is hidden AND an open owner_hide_audit exists (#103/#122). Current-hide best-effort under #119 scoped unhide; actioned_at parked on #103.';


--
-- Name: COLUMN campground_review_flags.status; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_review_flags.status IS 'open | dismissed | actioned. Hide marks open → actioned. Queue lists open flags for actions; when hidden with an open owner_hide_audit, also surfaces up to 20 newest actioned source=report rows with created_at <= hidden_at as read-only context (#103/#122).';


--
-- Name: COLUMN campground_review_flags.is_owner_flag; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_review_flags.is_owner_flag IS 'True when reporter was campgrounds.owner_id at insert time (priority for admins).';


--
-- Name: COLUMN campground_review_flags.source; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_review_flags.source IS 'report = guest/owner flag RPC (one per reporter per review). owner_hide_audit = append-only row from set_campground_review_hidden (park owner hide; not unique with reports) (#103/#117/#119). Backfill in 20261206040854 was intentionally open-only (hidden_by match); live count of is_owner_flag AND source=report AND status<>open was 0.';


--
-- Name: campground_reviews; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.campground_reviews (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    campground_id uuid NOT NULL,
    booking_id uuid NOT NULL,
    user_id uuid NOT NULL,
    rating smallint NOT NULL,
    body text,
    author_display_name text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    hidden_at timestamp with time zone,
    booking_confirmed boolean DEFAULT true NOT NULL,
    edited_at timestamp with time zone,
    hidden_by uuid,
    hidden_reason text,
    owner_reply text,
    owner_replied_at timestamp with time zone,
    owner_replied_by uuid,
    hidden_by_role text,
    elevated_unhide_at timestamp with time zone,
    CONSTRAINT campground_reviews_author_display_name_chk CHECK (((author_display_name IS NULL) OR ((author_display_name = btrim(author_display_name)) AND (char_length(author_display_name) >= 1) AND (char_length(author_display_name) <= 120) AND (author_display_name !~ '[[:cntrl:]]'::text)))),
    CONSTRAINT campground_reviews_body_chk CHECK (((body IS NULL) OR ((body = btrim(body, ' 
	'::text)) AND (char_length(body) >= 1) AND (char_length(body) <= 2000) AND (body !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'::text)))),
    CONSTRAINT campground_reviews_hidden_audit_chk CHECK ((((hidden_at IS NULL) AND (hidden_by IS NULL) AND (hidden_reason IS NULL) AND (hidden_by_role IS NULL)) OR ((hidden_at IS NOT NULL) AND (hidden_by_role = ANY (ARRAY['owner'::text, 'elevated'::text]))))),
    CONSTRAINT campground_reviews_hidden_reason_chk CHECK (((hidden_reason IS NULL) OR ((hidden_reason = btrim(hidden_reason)) AND (char_length(hidden_reason) >= 1) AND (char_length(hidden_reason) <= 500) AND (hidden_reason !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'::text)))),
    CONSTRAINT campground_reviews_owner_reply_chk CHECK (((owner_reply IS NULL) OR ((owner_reply = btrim(owner_reply)) AND (char_length(owner_reply) >= 1) AND (char_length(owner_reply) <= 2000) AND (owner_reply !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'::text) AND (owner_reply ~ '[^[:space:]]'::text)))),
    CONSTRAINT campground_reviews_owner_reply_pair_chk CHECK (((owner_reply IS NULL) = (owner_replied_at IS NULL))),
    CONSTRAINT campground_reviews_rating_chk CHECK (((rating >= 1) AND (rating <= 5)))
);


--
-- Name: TABLE campground_reviews; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.campground_reviews IS 'Guest ratings for parks (L2). One review per confirmed booking after UTC checkout day. Public SELECT: hidden_at IS NULL AND booking_confirmed. Guest INSERT/UPDATE own (edit forever; edited_at on rating/body change). Moderation: owner/admin/platform_admin via set_campground_review_hidden (hidden_at/by/reason). Flags in campground_review_flags (#103). Owner self-rate blocked; pagination + flagged admin UI + owner reply deferred.';


--
-- Name: COLUMN campground_reviews.booking_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_reviews.booking_id IS 'Confirmed stay that authorizes the review. UNIQUE — one review per booking.';


--
-- Name: COLUMN campground_reviews.rating; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_reviews.rating IS 'Integer stars 1–5.';


--
-- Name: COLUMN campground_reviews.body; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_reviews.body IS 'Optional trimmed review text (1–2000 chars). Newlines allowed; leading/trailing space/newline/tab stripped (align parseReviewBody). Other control chars forbidden (#102 round 2).';


--
-- Name: COLUMN campground_reviews.author_display_name; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_reviews.author_display_name IS 'First-name snapshot at write (or NULL). Cleared on anonymize. UI shows translated Guest when NULL (#102 review).';


--
-- Name: COLUMN campground_reviews.hidden_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_reviews.hidden_at IS 'When set, review is hidden from public list/stats. platform_admin only. Full moderation/owner reply deferred (#102).';


--
-- Name: COLUMN campground_reviews.booking_confirmed; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_reviews.booking_confirmed IS 'True while the authorizing booking status is confirmed. Maintained by BEFORE INSERT (always true) and AFTER UPDATE OF status_id ON bookings. Public SELECT/stats filter this column so callers need no bookings privilege (#102 round 2).';


--
-- Name: COLUMN campground_reviews.edited_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_reviews.edited_at IS 'Set by BEFORE trigger only when the row owner changes rating or body. NULL = never guest-edited. Not updated_at (admin hide / anonymize / booking_confirmed sync also bump updated_at). Editing stays open forever (#103).';


--
-- Name: COLUMN campground_reviews.hidden_by; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_reviews.hidden_by IS 'Moderator who hid the review (profiles.id). Cleared on unhide (#103).';


--
-- Name: COLUMN campground_reviews.hidden_reason; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_reviews.hidden_reason IS 'Optional moderator reason (1–500). Cleared on unhide (#103).';


--
-- Name: COLUMN campground_reviews.owner_reply; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_reviews.owner_reply IS 'One public park response per review (1–2000). NULL = no reply (#103 L2.5).';


--
-- Name: COLUMN campground_reviews.owner_replied_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_reviews.owner_replied_at IS 'When owner_reply was last set/changed. Cleared with owner_reply (#103 L2.5).';


--
-- Name: COLUMN campground_reviews.owner_replied_by; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_reviews.owner_replied_by IS 'profiles.id of who last set owner_reply (park owner for V1). No anon/authenticated SELECT grant. Admin reply-as-park deferred (#103 L2.5).';


--
-- Name: COLUMN campground_reviews.hidden_by_role; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_reviews.hidden_by_role IS 'Role at hide time: owner (non-elevated park-owner path) or elevated (is_support_admin). When the caller is both park owner and support admin, elevated wins — same as hide path (no owner_hide_audit / no owner rate cap). Durable vs demotion/delete of hidden_by. Cleared on unhide. NULL when public. Pre-#103d hides stay NULL permanently (no backfill; live hidden count was 0 at apply) (#103/#115/#103d).';


--
-- Name: COLUMN campground_reviews.elevated_unhide_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campground_reviews.elevated_unhide_at IS 'Support-admin "keep visible" approval of current content (Hugo L2.4a). Stamped by elevated unhide and by dismiss_campground_review_flags when the review is currently visible (hidden_at IS NULL). While non-NULL, any park owner cannot hide — permanent until guest edit, survives ownership transfer (per-review, no TTL). Cleared by: guest distinct rating/body after normalize; or elevated hide (admin reverses approval). Owner hide only when already NULL. NULL = no gate. Dual-role out of product scope (#103 L2.4a).';


--
-- Name: CONSTRAINT campground_reviews_hidden_audit_chk ON campground_reviews; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON CONSTRAINT campground_reviews_hidden_audit_chk ON public.campground_reviews IS 'Public when hidden_at/by/reason/by_role all NULL. When hidden, hidden_at and hidden_by_role (owner|elevated) are required; hidden_by may become NULL if moderator profile hard-deleted (#103/#103d/#124).';


--
-- Name: CONSTRAINT campground_reviews_owner_reply_pair_chk ON campground_reviews; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON CONSTRAINT campground_reviews_owner_reply_pair_chk ON public.campground_reviews IS 'owner_reply and owner_replied_at null together. owner_replied_by may be NULL when profiles hard-delete SET NULL (same idea as hidden_by with hidden_at set).';


--
-- Name: commission_types_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.commission_types_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: commission_types_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.commission_types_id_seq OWNED BY public.commission_types.id;


--
-- Name: geocode_rate_buckets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.geocode_rate_buckets (
    bucket_key text NOT NULL,
    tokens double precision NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT geocode_rate_buckets_tokens_check CHECK ((tokens >= (0)::double precision))
);


--
-- Name: TABLE geocode_rate_buckets; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.geocode_rate_buckets IS 'Shared token buckets for Photon proxy fair-use (#24). Access only via SECURITY DEFINER RPCs.';


--
-- Name: owners_stripe; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.owners_stripe (
    owner_id uuid NOT NULL,
    stripe_account_id text NOT NULL,
    onboarding_complete boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: photon_circuit_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.photon_circuit_state (
    id integer DEFAULT 1 NOT NULL,
    failure_count integer DEFAULT 0 NOT NULL,
    open_until timestamp with time zone,
    CONSTRAINT photon_circuit_state_failure_count_check CHECK ((failure_count >= 0)),
    CONSTRAINT photon_circuit_state_id_check CHECK ((id = 1))
);


--
-- Name: TABLE photon_circuit_state; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.photon_circuit_state IS 'Single-row Photon upstream circuit breaker (#24).';


--
-- Name: site_amenities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.site_amenities (
    site_id uuid NOT NULL,
    amenity_id uuid NOT NULL
);


--
-- Name: site_availability_blocks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.site_availability_blocks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    site_id uuid NOT NULL,
    starts_on date NOT NULL,
    ends_on date NOT NULL,
    note text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT site_availability_blocks_max_nights_chk CHECK (((ends_on - starts_on) <= 1096)),
    CONSTRAINT site_availability_blocks_note_chk CHECK (((note IS NULL) OR ((note = btrim(note)) AND (char_length(note) >= 1) AND (char_length(note) <= 500) AND (note !~ '[[:cntrl:]]'::text)))),
    CONSTRAINT site_availability_blocks_range_chk CHECK ((ends_on > starts_on))
);


--
-- Name: TABLE site_availability_blocks; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.site_availability_blocks IS 'Owner/admin blocked date ranges per site (D4/#86). Half-open [starts_on, ends_on). RLS: platform_admin CRUD; park owner SELECT only until Phase E; anon/guest none. Mutually exclusive with pending/confirmed bookings (triggers + site lock).';


--
-- Name: COLUMN site_availability_blocks.starts_on; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.site_availability_blocks.starts_on IS 'First blocked night (inclusive). Same calendar date semantics as bookings.check_in.';


--
-- Name: COLUMN site_availability_blocks.ends_on; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.site_availability_blocks.ends_on IS 'Exclusive end date (morning after last blocked night). Same as bookings.check_out.';


--
-- Name: COLUMN site_availability_blocks.note; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.site_availability_blocks.note IS 'Optional trimmed note (1–500 chars). NULL = no note.';


--
-- Name: COLUMN site_availability_blocks.created_by; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.site_availability_blocks.created_by IS 'Profile that created the block. Always set from auth.uid() on INSERT (#86); NULL when inserted without a JWT (service_role/system). Clients cannot spoof.';


--
-- Name: CONSTRAINT site_availability_blocks_max_nights_chk ON site_availability_blocks; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON CONSTRAINT site_availability_blocks_max_nights_chk ON public.site_availability_blocks IS 'Cap one block at 1096 nights (~3y). Matches lib SITE_AVAILABILITY_MAX_NIGHTS (#86).';


--
-- Name: site_types; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.site_types (
    id integer NOT NULL,
    code text NOT NULL,
    is_lodging boolean DEFAULT false NOT NULL,
    requires_max_rig boolean DEFAULT false NOT NULL,
    allows_driveway boolean DEFAULT true NOT NULL,
    guest_filterable boolean DEFAULT false NOT NULL,
    label_en text NOT NULL,
    label_fr text NOT NULL,
    CONSTRAINT site_types_code_format CHECK (((char_length(btrim(code)) > 0) AND (char_length(code) <= 64) AND (code ~ '^[A-Z][A-Z0-9_]*$'::text))),
    CONSTRAINT site_types_label_en_length CHECK ((char_length(label_en) <= 120)),
    CONSTRAINT site_types_label_en_nonempty CHECK ((length(btrim(label_en)) > 0)),
    CONSTRAINT site_types_label_fr_length CHECK ((char_length(label_fr) <= 120)),
    CONSTRAINT site_types_label_fr_nonempty CHECK ((length(btrim(label_fr)) > 0)),
    CONSTRAINT site_types_lodging_attrs_consistent CHECK (((NOT is_lodging) OR ((NOT requires_max_rig) AND (NOT allows_driveway))))
);


--
-- Name: COLUMN site_types.is_lodging; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.site_types.is_lodging IS 'Guest stay=lodging vs camping; sites of lodging types forbid max_rig/driveway.';


--
-- Name: COLUMN site_types.requires_max_rig; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.site_types.requires_max_rig IS 'When true, sites must have max_rig_length > 0 (RV / RV_AND_TENT).';


--
-- Name: COLUMN site_types.allows_driveway; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.site_types.allows_driveway IS 'When false, sites.driveway_type must be null.';


--
-- Name: COLUMN site_types.guest_filterable; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.site_types.guest_filterable IS 'When true, code may appear in guest fine site-type search filters.';


--
-- Name: COLUMN site_types.label_en; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.site_types.label_en IS 'English display label (admin + guest UI).';


--
-- Name: COLUMN site_types.label_fr; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.site_types.label_fr IS 'French display label (admin + guest UI).';


--
-- Name: CONSTRAINT site_types_code_format ON site_types; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON CONSTRAINT site_types_code_format ON public.site_types IS 'Lookup codes: 1–64 chars, /^[A-Z][A-Z0-9_]*$/ after app uppercase normalize.';


--
-- Name: site_types_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.site_types_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: site_types_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.site_types_id_seq OWNED BY public.site_types.id;


--
-- Name: sites; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sites (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    campground_id uuid NOT NULL,
    name text NOT NULL,
    site_type_id integer NOT NULL,
    max_rig_length numeric(4,1),
    price_per_night_base numeric(8,2) NOT NULL,
    pricing_rules jsonb DEFAULT '{}'::jsonb NOT NULL,
    min_stay_nights integer DEFAULT 1,
    description text,
    photos text[] DEFAULT '{}'::text[],
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    electricity_amps smallint[] DEFAULT '{}'::smallint[] NOT NULL,
    driveway_type text,
    max_guests smallint DEFAULT 6 NOT NULL,
    CONSTRAINT sites_driveway_type_valid CHECK (((driveway_type IS NULL) OR (driveway_type = ANY (ARRAY['PULL_THROUGH'::text, 'BACK_IN'::text])))),
    CONSTRAINT sites_electricity_amps_valid CHECK (public.electricity_amps_valid(electricity_amps)),
    CONSTRAINT sites_max_guests_range CHECK (((max_guests >= 1) AND (max_guests <= 20))),
    CONSTRAINT sites_pricing_rules_object CHECK ((jsonb_typeof(pricing_rules) = 'object'::text))
);


--
-- Name: COLUMN sites.max_rig_length; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.sites.max_rig_length IS 'Maximum rig length in feet (canonical). Guest search min_rig_length and URL rigLength use the same unit. Metres are display-only (rigUnit=m); convert at the app edge.';


--
-- Name: COLUMN sites.price_per_night_base; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.sites.price_per_night_base IS 'Nightly base amount in parent campgrounds.currency. Guest search uses base (+ optional per-person when guest_count set) when stay dates are unset; with check_in/check_out, maxPrice / sort / cards use site_effective_nightly_price (pricing_rules weekend/season/per-person).';


--
-- Name: COLUMN sites.pricing_rules; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.sites.pricing_rules IS 'JSON object for dynamic pricing. Recognized: weekend {amount|multiplier} (Fri/Sat), season/seasons [{start,end,amount|multiplier}] MM-DD (may wrap), perPerson / per_person / per-person {amount, included?} when guest count set (included defaults to 0). Default {}. Must be a JSON object (CHECK sites_pricing_rules_object).';


--
-- Name: COLUMN sites.photos; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.sites.photos IS 'Public image URLs for this site (Supabase Storage park-media bucket). Empty array = no photos; guest UI keeps placeholders.';


--
-- Name: COLUMN sites.electricity_amps; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.sites.electricity_amps IS 'Available pedestal outlet amps for this site; empty = no electricity. Allowed: 15 (combined 15/20A), 30, 50; no duplicates.';


--
-- Name: COLUMN sites.driveway_type; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.sites.driveway_type IS 'Site driveway: PULL_THROUGH | BACK_IN | NULL (unknown). Guest search same-site filter.';


--
-- Name: COLUMN sites.max_guests; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.sites.max_guests IS 'Max party size for this site (A25). Range guest_count_min()..guest_count_max(). Search/book guests filter and create_booking over_capacity use this column.';


--
-- Name: CONSTRAINT sites_max_guests_range ON sites; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON CONSTRAINT sites_max_guests_range ON public.sites IS 'A25: 1..20 literals — keep in sync with guest_count_min/max() and lib/guest-count.ts. Changing the bound needs a data migration + re-CHECK.';


--
-- Name: user_roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_roles (
    id integer NOT NULL,
    code text NOT NULL
);


--
-- Name: user_roles_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.user_roles_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: user_roles_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.user_roles_id_seq OWNED BY public.user_roles.id;


--
-- Name: v_campground_review_stats; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.v_campground_review_stats WITH (security_invoker='true') AS
 SELECT campground_id,
    (count(*))::integer AS review_count,
    round(avg(rating), 2) AS average_rating
   FROM public.campground_reviews r
  WHERE ((hidden_at IS NULL) AND booking_confirmed)
  GROUP BY campground_id;


--
-- Name: VIEW v_campground_review_stats; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON VIEW public.v_campground_review_stats IS 'Per-park review count + average (L2). Excludes hidden and non-confirmed (booking_confirmed). security_invoker; no bookings join (#102 round 2).';


--
-- Name: v_campgrounds; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.v_campgrounds WITH (security_invoker='true') AS
 SELECT id,
    name,
    description,
    address,
    city,
    province,
    country,
    website,
    phone,
    public.st_y((location)::public.geometry) AS latitude,
    public.st_x((location)::public.geometry) AS longitude,
    currency,
    cover_photo
   FROM public.campgrounds
  WHERE (active = true);


--
-- Name: VIEW v_campgrounds; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON VIEW public.v_campgrounds IS 'Guest-facing active campgrounds (no commission fields; security_invoker).';


--
-- Name: amenity_categories id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.amenity_categories ALTER COLUMN id SET DEFAULT nextval('public.amenity_categories_id_seq'::regclass);


--
-- Name: booking_statuses id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_statuses ALTER COLUMN id SET DEFAULT nextval('public.booking_statuses_id_seq'::regclass);


--
-- Name: commission_types id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.commission_types ALTER COLUMN id SET DEFAULT nextval('public.commission_types_id_seq'::regclass);


--
-- Name: site_types id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_types ALTER COLUMN id SET DEFAULT nextval('public.site_types_id_seq'::regclass);


--
-- Name: user_roles id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_roles ALTER COLUMN id SET DEFAULT nextval('public.user_roles_id_seq'::regclass);


--
-- Name: amenities amenities_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.amenities
    ADD CONSTRAINT amenities_name_key UNIQUE (code);


--
-- Name: amenities amenities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.amenities
    ADD CONSTRAINT amenities_pkey PRIMARY KEY (id);


--
-- Name: amenity_categories amenity_categories_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.amenity_categories
    ADD CONSTRAINT amenity_categories_name_key UNIQUE (code);


--
-- Name: amenity_categories amenity_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.amenity_categories
    ADD CONSTRAINT amenity_categories_pkey PRIMARY KEY (id);


--
-- Name: booking_statuses booking_statuses_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_statuses
    ADD CONSTRAINT booking_statuses_name_key UNIQUE (name);


--
-- Name: booking_statuses booking_statuses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_statuses
    ADD CONSTRAINT booking_statuses_pkey PRIMARY KEY (id);


--
-- Name: bookings bookings_no_overlap; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_no_overlap EXCLUDE USING gist (site_id WITH =, daterange(check_in, check_out, '[)'::text) WITH &&) WHERE ((status_id = ANY (ARRAY[1, 2])));


--
-- Name: CONSTRAINT bookings_no_overlap ON bookings; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON CONSTRAINT bookings_no_overlap ON public.bookings IS 'No overlapping pending/confirmed stays on the same site (#80/#82). Half-open daterange [check_in, check_out). Re-adding rebuilds GiST under ACCESS EXCLUSIVE. Map 23P01 in Phase D create RPC → DB_DATES_UNAVAILABLE.';


--
-- Name: bookings bookings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_pkey PRIMARY KEY (id);


--
-- Name: campground_amenities campground_amenities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campground_amenities
    ADD CONSTRAINT campground_amenities_pkey PRIMARY KEY (campground_id, amenity_id);


--
-- Name: campground_bookmarks campground_bookmarks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campground_bookmarks
    ADD CONSTRAINT campground_bookmarks_pkey PRIMARY KEY (user_id, campground_id);


--
-- Name: campground_review_flags campground_review_flags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campground_review_flags
    ADD CONSTRAINT campground_review_flags_pkey PRIMARY KEY (id);


--
-- Name: campground_reviews campground_reviews_booking_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campground_reviews
    ADD CONSTRAINT campground_reviews_booking_unique UNIQUE (booking_id);


--
-- Name: campground_reviews campground_reviews_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campground_reviews
    ADD CONSTRAINT campground_reviews_pkey PRIMARY KEY (id);


--
-- Name: campgrounds campgrounds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campgrounds
    ADD CONSTRAINT campgrounds_pkey PRIMARY KEY (id);


--
-- Name: commission_types commission_types_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.commission_types
    ADD CONSTRAINT commission_types_name_key UNIQUE (name);


--
-- Name: commission_types commission_types_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.commission_types
    ADD CONSTRAINT commission_types_pkey PRIMARY KEY (id);


--
-- Name: geocode_rate_buckets geocode_rate_buckets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.geocode_rate_buckets
    ADD CONSTRAINT geocode_rate_buckets_pkey PRIMARY KEY (bucket_key);


--
-- Name: owners_stripe owners_stripe_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.owners_stripe
    ADD CONSTRAINT owners_stripe_pkey PRIMARY KEY (owner_id);


--
-- Name: photon_circuit_state photon_circuit_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.photon_circuit_state
    ADD CONSTRAINT photon_circuit_state_pkey PRIMARY KEY (id);


--
-- Name: profiles profiles_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_email_key UNIQUE (email);


--
-- Name: profiles profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);


--
-- Name: site_amenities site_amenities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_amenities
    ADD CONSTRAINT site_amenities_pkey PRIMARY KEY (site_id, amenity_id);


--
-- Name: site_availability_blocks site_availability_blocks_no_overlap; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_availability_blocks
    ADD CONSTRAINT site_availability_blocks_no_overlap EXCLUDE USING gist (site_id WITH =, daterange(starts_on, ends_on, '[)'::text) WITH &&);


--
-- Name: CONSTRAINT site_availability_blocks_no_overlap ON site_availability_blocks; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON CONSTRAINT site_availability_blocks_no_overlap ON public.site_availability_blocks IS 'No overlapping blocks on the same site (D4). Half-open daterange [starts_on, ends_on). Adjacent ranges OK. Map 23P01 → DB_AVAILABILITY_BLOCK_OVERLAP in the app.';


--
-- Name: site_availability_blocks site_availability_blocks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_availability_blocks
    ADD CONSTRAINT site_availability_blocks_pkey PRIMARY KEY (id);


--
-- Name: site_types site_types_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_types
    ADD CONSTRAINT site_types_name_key UNIQUE (code);


--
-- Name: site_types site_types_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_types
    ADD CONSTRAINT site_types_pkey PRIMARY KEY (id);


--
-- Name: sites sites_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sites
    ADD CONSTRAINT sites_pkey PRIMARY KEY (id);


--
-- Name: user_roles user_roles_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_name_key UNIQUE (code);


--
-- Name: user_roles user_roles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_pkey PRIMARY KEY (id);


--
-- Name: amenities_code_canonical_key_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX amenities_code_canonical_key_uidx ON public.amenities USING btree (public.amenity_code_canonical_key(code));


--
-- Name: INDEX amenities_code_canonical_key_uidx; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON INDEX public.amenities_code_canonical_key_uidx IS 'Guest search (#24/#47): one catalog row per canonical amenity key.';


--
-- Name: bookings_confirmation_email_retry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_confirmation_email_retry_idx ON public.bookings USING btree (status_id, confirmation_email_last_attempt_at NULLS FIRST, updated_at DESC) WHERE (confirmation_email_sent_at IS NULL);


--
-- Name: bookings_dates_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_dates_idx ON public.bookings USING btree (site_id, check_in, check_out);


--
-- Name: bookings_pending_hold_expires_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_pending_hold_expires_at_idx ON public.bookings USING btree (hold_expires_at) WHERE (hold_expires_at IS NOT NULL);


--
-- Name: INDEX bookings_pending_hold_expires_at_idx; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON INDEX public.bookings_pending_hold_expires_at_idx IS 'Sweeper lookup for expired pending holds (#82).';


--
-- Name: bookings_site_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_site_idx ON public.bookings USING btree (site_id);


--
-- Name: bookings_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_user_idx ON public.bookings USING btree (user_id);


--
-- Name: campground_bookmarks_campground_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX campground_bookmarks_campground_id_idx ON public.campground_bookmarks USING btree (campground_id);


--
-- Name: campground_bookmarks_user_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX campground_bookmarks_user_created_idx ON public.campground_bookmarks USING btree (user_id, created_at DESC);


--
-- Name: campground_review_flags_open_owner_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX campground_review_flags_open_owner_idx ON public.campground_review_flags USING btree (status, is_owner_flag DESC, created_at DESC) WHERE (status = 'open'::text);


--
-- Name: campground_review_flags_reporter_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX campground_review_flags_reporter_created_idx ON public.campground_review_flags USING btree (reporter_id, created_at DESC);


--
-- Name: campground_review_flags_review_reporter_report_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX campground_review_flags_review_reporter_report_uidx ON public.campground_review_flags USING btree (review_id, reporter_id) WHERE (source = 'report'::text);


--
-- Name: campground_review_flags_review_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX campground_review_flags_review_status_idx ON public.campground_review_flags USING btree (review_id, status);


--
-- Name: campground_reviews_campground_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX campground_reviews_campground_created_idx ON public.campground_reviews USING btree (campground_id, created_at DESC);


--
-- Name: INDEX campground_reviews_campground_created_idx; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON INDEX public.campground_reviews_campground_created_idx IS 'List recent reviews per park (L2 guest UI).';


--
-- Name: campground_reviews_campground_public_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX campground_reviews_campground_public_idx ON public.campground_reviews USING btree (campground_id, created_at DESC, id DESC) WHERE ((hidden_at IS NULL) AND booking_confirmed);


--
-- Name: INDEX campground_reviews_campground_public_idx; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON INDEX public.campground_reviews_campground_public_idx IS 'Public list/stats + keyset page (created_at, id) per park (#102/#103).';


--
-- Name: campground_reviews_user_campground_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX campground_reviews_user_campground_idx ON public.campground_reviews USING btree (user_id, campground_id);


--
-- Name: INDEX campground_reviews_user_campground_idx; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON INDEX public.campground_reviews_user_campground_idx IS 'Guest own reviews for a park (edit / eligibility checks).';


--
-- Name: campgrounds_city_unaccent_trgm_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX campgrounds_city_unaccent_trgm_idx ON public.campgrounds USING gin (public.immutable_unaccent(city) extensions.gin_trgm_ops) WHERE (city IS NOT NULL);


--
-- Name: campgrounds_location_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX campgrounds_location_idx ON public.campgrounds USING gist (location);


--
-- Name: campgrounds_name_unaccent_trgm_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX campgrounds_name_unaccent_trgm_idx ON public.campgrounds USING gin (public.immutable_unaccent(name) extensions.gin_trgm_ops);


--
-- Name: campgrounds_owner_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX campgrounds_owner_idx ON public.campgrounds USING btree (owner_id);


--
-- Name: campgrounds_province_unaccent_trgm_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX campgrounds_province_unaccent_trgm_idx ON public.campgrounds USING gin (public.immutable_unaccent(province) extensions.gin_trgm_ops) WHERE (province IS NOT NULL);


--
-- Name: geocode_rate_buckets_updated_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX geocode_rate_buckets_updated_at_idx ON public.geocode_rate_buckets USING btree (updated_at);


--
-- Name: idx_profiles_role_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_profiles_role_id ON public.profiles USING btree (role_id);


--
-- Name: site_availability_blocks_site_starts_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX site_availability_blocks_site_starts_idx ON public.site_availability_blocks USING btree (site_id, starts_on);


--
-- Name: INDEX site_availability_blocks_site_starts_idx; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON INDEX public.site_availability_blocks_site_starts_idx IS 'List/filter blocks by site chronologically (D4 admin UI + D7 date search).';


--
-- Name: sites_campground_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sites_campground_idx ON public.sites USING btree (campground_id);


--
-- Name: amenities protect_hookup_amenity_codes; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER protect_hookup_amenity_codes BEFORE DELETE OR UPDATE ON public.amenities FOR EACH ROW EXECUTE FUNCTION public.protect_hookup_amenity_codes();


--
-- Name: site_types protect_seeded_site_type_codes; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER protect_seeded_site_type_codes BEFORE DELETE OR UPDATE ON public.site_types FOR EACH ROW EXECUTE FUNCTION public.protect_seeded_site_type_codes();


--
-- Name: campgrounds restrict_campground_sensitive_fields; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER restrict_campground_sensitive_fields BEFORE UPDATE ON public.campgrounds FOR EACH ROW EXECUTE FUNCTION public.restrict_campground_updates();


--
-- Name: site_types site_types_enforce_sites_compatible; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER site_types_enforce_sites_compatible BEFORE UPDATE OF is_lodging, requires_max_rig, allows_driveway ON public.site_types FOR EACH ROW EXECUTE FUNCTION public.site_types_enforce_sites_compatible();


--
-- Name: sites sites_enforce_type_attributes; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER sites_enforce_type_attributes BEFORE INSERT OR UPDATE OF site_type_id, max_rig_length, driveway_type ON public.sites FOR EACH ROW EXECUTE FUNCTION public.sites_enforce_type_attributes();


--
-- Name: bookings trg_bookings_10_require_live_guest; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_bookings_10_require_live_guest BEFORE INSERT OR UPDATE OF user_id ON public.bookings FOR EACH ROW EXECUTE FUNCTION public.bookings_require_live_guest();


--
-- Name: bookings trg_bookings_20_pending_hold_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_bookings_20_pending_hold_guard BEFORE INSERT OR UPDATE OF status_id, hold_expires_at, pending_since, user_id ON public.bookings FOR EACH ROW EXECUTE FUNCTION public.bookings_pending_hold_guard();


--
-- Name: bookings trg_bookings_refuse_blocked_dates; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_bookings_refuse_blocked_dates BEFORE INSERT OR UPDATE OF site_id, check_in, check_out, status_id ON public.bookings FOR EACH ROW EXECUTE FUNCTION public.bookings_refuse_blocked_dates();


--
-- Name: campground_review_flags trg_campground_review_flags_before_insert; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_campground_review_flags_before_insert BEFORE INSERT ON public.campground_review_flags FOR EACH ROW EXECUTE FUNCTION public.campground_review_flags_before_insert();


--
-- Name: campground_reviews trg_campground_reviews_before_write; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_campground_reviews_before_write BEFORE INSERT OR UPDATE ON public.campground_reviews FOR EACH ROW EXECUTE FUNCTION public.campground_reviews_before_write();


--
-- Name: bookings trg_campground_reviews_sync_booking_confirmed; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_campground_reviews_sync_booking_confirmed AFTER UPDATE OF status_id ON public.bookings FOR EACH ROW EXECUTE FUNCTION public.campground_reviews_sync_booking_confirmed();


--
-- Name: campgrounds trg_campgrounds_enforce_commission_value; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_campgrounds_enforce_commission_value BEFORE INSERT OR UPDATE OF commission_type_id, commission_value ON public.campgrounds FOR EACH ROW EXECUTE FUNCTION public.campgrounds_enforce_commission_value();


--
-- Name: commission_types trg_commission_types_refuse_name_rename; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_commission_types_refuse_name_rename BEFORE UPDATE OF name ON public.commission_types FOR EACH ROW EXECUTE FUNCTION public.commission_types_refuse_name_rename();


--
-- Name: profiles trg_profiles_set_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_profiles_set_updated_at BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.profiles_set_updated_at();


--
-- Name: campgrounds trg_protect_campground_currency_change; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_protect_campground_currency_change BEFORE UPDATE OF currency ON public.campgrounds FOR EACH ROW EXECUTE FUNCTION public.protect_campground_currency_change();


--
-- Name: profiles trg_reject_profile_delete_when_bookings; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_reject_profile_delete_when_bookings BEFORE DELETE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.reject_profile_delete_when_bookings();


--
-- Name: profiles trg_restrict_profile_role_id_change; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_restrict_profile_role_id_change BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.restrict_profile_role_id_change();


--
-- Name: site_availability_blocks trg_site_availability_blocks_before_write; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_site_availability_blocks_before_write BEFORE INSERT OR UPDATE ON public.site_availability_blocks FOR EACH ROW EXECUTE FUNCTION public.site_availability_blocks_before_write();


--
-- Name: site_availability_blocks trg_site_availability_blocks_refuse_live_bookings; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_site_availability_blocks_refuse_live_bookings BEFORE INSERT OR UPDATE OF site_id, starts_on, ends_on ON public.site_availability_blocks FOR EACH ROW EXECUTE FUNCTION public.site_availability_blocks_refuse_live_bookings();


--
-- Name: sites trg_sites_lock_campground_for_currency; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_sites_lock_campground_for_currency BEFORE INSERT OR UPDATE OF campground_id ON public.sites FOR EACH ROW EXECUTE FUNCTION public.sites_lock_campground_for_currency();


--
-- Name: amenities amenities_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.amenities
    ADD CONSTRAINT amenities_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.amenity_categories(id);


--
-- Name: bookings bookings_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id) ON DELETE RESTRICT;


--
-- Name: bookings bookings_status_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_status_id_fkey FOREIGN KEY (status_id) REFERENCES public.booking_statuses(id);


--
-- Name: bookings bookings_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE RESTRICT;


--
-- Name: campground_amenities campground_amenities_amenity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campground_amenities
    ADD CONSTRAINT campground_amenities_amenity_id_fkey FOREIGN KEY (amenity_id) REFERENCES public.amenities(id) ON DELETE CASCADE;


--
-- Name: campground_amenities campground_amenities_campground_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campground_amenities
    ADD CONSTRAINT campground_amenities_campground_id_fkey FOREIGN KEY (campground_id) REFERENCES public.campgrounds(id) ON DELETE CASCADE;


--
-- Name: campground_bookmarks campground_bookmarks_campground_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campground_bookmarks
    ADD CONSTRAINT campground_bookmarks_campground_id_fkey FOREIGN KEY (campground_id) REFERENCES public.campgrounds(id) ON DELETE CASCADE;


--
-- Name: campground_bookmarks campground_bookmarks_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campground_bookmarks
    ADD CONSTRAINT campground_bookmarks_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: campground_review_flags campground_review_flags_reporter_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campground_review_flags
    ADD CONSTRAINT campground_review_flags_reporter_id_fkey FOREIGN KEY (reporter_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: campground_review_flags campground_review_flags_review_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campground_review_flags
    ADD CONSTRAINT campground_review_flags_review_id_fkey FOREIGN KEY (review_id) REFERENCES public.campground_reviews(id) ON DELETE CASCADE;


--
-- Name: campground_reviews campground_reviews_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campground_reviews
    ADD CONSTRAINT campground_reviews_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id) ON DELETE RESTRICT;


--
-- Name: campground_reviews campground_reviews_campground_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campground_reviews
    ADD CONSTRAINT campground_reviews_campground_id_fkey FOREIGN KEY (campground_id) REFERENCES public.campgrounds(id) ON DELETE CASCADE;


--
-- Name: campground_reviews campground_reviews_hidden_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campground_reviews
    ADD CONSTRAINT campground_reviews_hidden_by_fkey FOREIGN KEY (hidden_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: campground_reviews campground_reviews_owner_replied_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campground_reviews
    ADD CONSTRAINT campground_reviews_owner_replied_by_fkey FOREIGN KEY (owner_replied_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: campground_reviews campground_reviews_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campground_reviews
    ADD CONSTRAINT campground_reviews_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE RESTRICT;


--
-- Name: campgrounds campgrounds_commission_type_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campgrounds
    ADD CONSTRAINT campgrounds_commission_type_id_fkey FOREIGN KEY (commission_type_id) REFERENCES public.commission_types(id);


--
-- Name: profiles profiles_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: profiles profiles_preferred_site_type_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_preferred_site_type_id_fkey FOREIGN KEY (preferred_site_type_id) REFERENCES public.site_types(id);


--
-- Name: profiles profiles_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_role_id_fkey FOREIGN KEY (role_id) REFERENCES public.user_roles(id);


--
-- Name: site_amenities site_amenities_amenity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_amenities
    ADD CONSTRAINT site_amenities_amenity_id_fkey FOREIGN KEY (amenity_id) REFERENCES public.amenities(id) ON DELETE CASCADE;


--
-- Name: site_amenities site_amenities_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_amenities
    ADD CONSTRAINT site_amenities_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id) ON DELETE CASCADE;


--
-- Name: site_availability_blocks site_availability_blocks_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_availability_blocks
    ADD CONSTRAINT site_availability_blocks_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: site_availability_blocks site_availability_blocks_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_availability_blocks
    ADD CONSTRAINT site_availability_blocks_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id) ON DELETE CASCADE;


--
-- Name: sites sites_campground_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sites
    ADD CONSTRAINT sites_campground_id_fkey FOREIGN KEY (campground_id) REFERENCES public.campgrounds(id) ON DELETE CASCADE;


--
-- Name: sites sites_site_type_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sites
    ADD CONSTRAINT sites_site_type_id_fkey FOREIGN KEY (site_type_id) REFERENCES public.site_types(id);


--
-- Name: commission_types Owners, admins and platform_admin can read commission_types; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Owners, admins and platform_admin can read commission_types" ON public.commission_types FOR SELECT TO authenticated USING ((public.current_user_role_code() = ANY (ARRAY['owner'::text, 'admin'::text, 'platform_admin'::text])));


--
-- Name: amenities; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.amenities ENABLE ROW LEVEL SECURITY;

--
-- Name: amenities amenities_delete_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY amenities_delete_platform_admin ON public.amenities FOR DELETE TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: amenities amenities_insert_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY amenities_insert_platform_admin ON public.amenities FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: amenities amenities_select_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY amenities_select_all ON public.amenities FOR SELECT TO anon, authenticated USING (true);


--
-- Name: amenities amenities_update_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY amenities_update_platform_admin ON public.amenities FOR UPDATE TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin)) WITH CHECK (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: amenity_categories; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.amenity_categories ENABLE ROW LEVEL SECURITY;

--
-- Name: amenity_categories amenity_categories_delete_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY amenity_categories_delete_platform_admin ON public.amenity_categories FOR DELETE TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: amenity_categories amenity_categories_insert_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY amenity_categories_insert_platform_admin ON public.amenity_categories FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: amenity_categories amenity_categories_select_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY amenity_categories_select_all ON public.amenity_categories FOR SELECT TO anon, authenticated USING (true);


--
-- Name: amenity_categories amenity_categories_update_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY amenity_categories_update_platform_admin ON public.amenity_categories FOR UPDATE TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin)) WITH CHECK (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: booking_statuses; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.booking_statuses ENABLE ROW LEVEL SECURITY;

--
-- Name: booking_statuses booking_statuses_select_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY booking_statuses_select_all ON public.booking_statuses FOR SELECT TO anon, authenticated USING (true);


--
-- Name: bookings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;

--
-- Name: bookings bookings_select_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY bookings_select_own ON public.bookings FOR SELECT TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));


--
-- Name: bookings bookings_select_park_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY bookings_select_park_owner ON public.bookings FOR SELECT TO authenticated USING ((site_id IN ( SELECT public.my_owned_site_ids() AS my_owned_site_ids)));


--
-- Name: bookings bookings_select_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY bookings_select_platform_admin ON public.bookings FOR SELECT TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: campground_amenities; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.campground_amenities ENABLE ROW LEVEL SECURITY;

--
-- Name: campground_amenities campground_amenities_delete_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campground_amenities_delete_platform_admin ON public.campground_amenities FOR DELETE TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: campground_amenities campground_amenities_insert_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campground_amenities_insert_platform_admin ON public.campground_amenities FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: campground_amenities campground_amenities_select_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campground_amenities_select_all ON public.campground_amenities FOR SELECT TO anon, authenticated USING (true);


--
-- Name: campground_amenities campground_amenities_update_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campground_amenities_update_platform_admin ON public.campground_amenities FOR UPDATE TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin)) WITH CHECK (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: campground_bookmarks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.campground_bookmarks ENABLE ROW LEVEL SECURITY;

--
-- Name: campground_bookmarks campground_bookmarks_delete_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campground_bookmarks_delete_own ON public.campground_bookmarks FOR DELETE TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));


--
-- Name: campground_bookmarks campground_bookmarks_insert_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campground_bookmarks_insert_own ON public.campground_bookmarks FOR INSERT TO authenticated WITH CHECK (((user_id = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM public.v_campgrounds v
  WHERE (v.id = campground_bookmarks.campground_id)))));


--
-- Name: POLICY campground_bookmarks_insert_own ON campground_bookmarks; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON POLICY campground_bookmarks_insert_own ON public.campground_bookmarks IS 'Own-row insert; campground must be visible via v_campgrounds (active). Delete stays own-row only so guests can unsave inactive parks (B6 #100).';


--
-- Name: campground_bookmarks campground_bookmarks_select_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campground_bookmarks_select_own ON public.campground_bookmarks FOR SELECT TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));


--
-- Name: campground_review_flags; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.campground_review_flags ENABLE ROW LEVEL SECURITY;

--
-- Name: campground_review_flags campground_review_flags_select_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campground_review_flags_select_own ON public.campground_review_flags FOR SELECT TO authenticated USING ((reporter_id = ( SELECT auth.uid() AS uid)));


--
-- Name: campground_review_flags campground_review_flags_select_support_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campground_review_flags_select_support_admin ON public.campground_review_flags FOR SELECT TO authenticated USING (( SELECT public.is_support_admin() AS is_support_admin));


--
-- Name: campground_reviews; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.campground_reviews ENABLE ROW LEVEL SECURITY;

--
-- Name: campground_reviews campground_reviews_delete_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campground_reviews_delete_platform_admin ON public.campground_reviews FOR DELETE TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: campground_reviews campground_reviews_insert_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campground_reviews_insert_own ON public.campground_reviews FOR INSERT TO authenticated WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));


--
-- Name: campground_reviews campground_reviews_select_moderator; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campground_reviews_select_moderator ON public.campground_reviews FOR SELECT TO authenticated USING ((booking_confirmed AND public.can_moderate_campground_reviews(campground_id)));


--
-- Name: campground_reviews campground_reviews_select_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campground_reviews_select_own ON public.campground_reviews FOR SELECT TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));


--
-- Name: campground_reviews campground_reviews_select_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campground_reviews_select_platform_admin ON public.campground_reviews FOR SELECT TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: campground_reviews campground_reviews_select_public; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campground_reviews_select_public ON public.campground_reviews FOR SELECT TO anon, authenticated USING (((hidden_at IS NULL) AND booking_confirmed));


--
-- Name: campground_reviews campground_reviews_update_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campground_reviews_update_own ON public.campground_reviews FOR UPDATE TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid))) WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));


--
-- Name: campground_reviews campground_reviews_update_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campground_reviews_update_platform_admin ON public.campground_reviews FOR UPDATE TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin)) WITH CHECK (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: campgrounds; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.campgrounds ENABLE ROW LEVEL SECURITY;

--
-- Name: campgrounds campgrounds_delete_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campgrounds_delete_platform_admin ON public.campgrounds FOR DELETE TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: campgrounds campgrounds_insert_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campgrounds_insert_platform_admin ON public.campgrounds FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: campgrounds campgrounds_select_active_anon; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campgrounds_select_active_anon ON public.campgrounds FOR SELECT TO anon USING (active);


--
-- Name: campgrounds campgrounds_select_active_or_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campgrounds_select_active_or_platform_admin ON public.campgrounds FOR SELECT TO authenticated USING ((active OR ( SELECT public.is_platform_admin() AS is_platform_admin)));


--
-- Name: campgrounds campgrounds_update_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY campgrounds_update_platform_admin ON public.campgrounds FOR UPDATE TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin)) WITH CHECK (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: commission_types; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.commission_types ENABLE ROW LEVEL SECURITY;

--
-- Name: geocode_rate_buckets; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.geocode_rate_buckets ENABLE ROW LEVEL SECURITY;

--
-- Name: photon_circuit_state; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.photon_circuit_state ENABLE ROW LEVEL SECURITY;

--
-- Name: profiles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

--
-- Name: profiles profiles_select_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY profiles_select_own ON public.profiles FOR SELECT TO authenticated USING ((id = ( SELECT auth.uid() AS uid)));


--
-- Name: profiles profiles_update_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY profiles_update_own ON public.profiles FOR UPDATE TO authenticated USING ((id = ( SELECT auth.uid() AS uid))) WITH CHECK ((id = ( SELECT auth.uid() AS uid)));


--
-- Name: site_amenities; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.site_amenities ENABLE ROW LEVEL SECURITY;

--
-- Name: site_amenities site_amenities_delete_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY site_amenities_delete_platform_admin ON public.site_amenities FOR DELETE TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: site_amenities site_amenities_insert_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY site_amenities_insert_platform_admin ON public.site_amenities FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: site_amenities site_amenities_select_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY site_amenities_select_all ON public.site_amenities FOR SELECT TO anon, authenticated USING (true);


--
-- Name: site_amenities site_amenities_update_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY site_amenities_update_platform_admin ON public.site_amenities FOR UPDATE TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin)) WITH CHECK (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: site_availability_blocks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.site_availability_blocks ENABLE ROW LEVEL SECURITY;

--
-- Name: site_availability_blocks site_availability_blocks_delete_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY site_availability_blocks_delete_platform_admin ON public.site_availability_blocks FOR DELETE TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: site_availability_blocks site_availability_blocks_insert_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY site_availability_blocks_insert_platform_admin ON public.site_availability_blocks FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: site_availability_blocks site_availability_blocks_select_park_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY site_availability_blocks_select_park_owner ON public.site_availability_blocks FOR SELECT TO authenticated USING ((site_id IN ( SELECT public.my_owned_site_ids() AS my_owned_site_ids)));


--
-- Name: site_availability_blocks site_availability_blocks_select_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY site_availability_blocks_select_platform_admin ON public.site_availability_blocks FOR SELECT TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: site_availability_blocks site_availability_blocks_update_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY site_availability_blocks_update_platform_admin ON public.site_availability_blocks FOR UPDATE TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin)) WITH CHECK (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: site_types; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.site_types ENABLE ROW LEVEL SECURITY;

--
-- Name: site_types site_types_delete_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY site_types_delete_platform_admin ON public.site_types FOR DELETE TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: site_types site_types_insert_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY site_types_insert_platform_admin ON public.site_types FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: site_types site_types_select_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY site_types_select_all ON public.site_types FOR SELECT TO anon, authenticated USING (true);


--
-- Name: site_types site_types_update_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY site_types_update_platform_admin ON public.site_types FOR UPDATE TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin)) WITH CHECK (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: sites; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.sites ENABLE ROW LEVEL SECURITY;

--
-- Name: sites sites_delete_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY sites_delete_platform_admin ON public.sites FOR DELETE TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: sites sites_insert_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY sites_insert_platform_admin ON public.sites FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: sites sites_select_active_park_anon; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY sites_select_active_park_anon ON public.sites FOR SELECT TO anon USING ((EXISTS ( SELECT 1
   FROM public.campgrounds c
  WHERE ((c.id = sites.campground_id) AND c.active))));


--
-- Name: sites sites_select_active_park_or_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY sites_select_active_park_or_platform_admin ON public.sites FOR SELECT TO authenticated USING ((( SELECT public.is_platform_admin() AS is_platform_admin) OR (EXISTS ( SELECT 1
   FROM public.campgrounds c
  WHERE ((c.id = sites.campground_id) AND c.active)))));


--
-- Name: sites sites_update_platform_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY sites_update_platform_admin ON public.sites FOR UPDATE TO authenticated USING (( SELECT public.is_platform_admin() AS is_platform_admin)) WITH CHECK (( SELECT public.is_platform_admin() AS is_platform_admin));


--
-- Name: user_roles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;

--
-- Name: user_roles user_roles_select_authenticated; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_roles_select_authenticated ON public.user_roles FOR SELECT TO authenticated USING (true);


--
-- PostgreSQL database dump complete
--




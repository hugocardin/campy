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
-- Name: private; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA private;


--
-- Name: SCHEMA private; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA private IS 'Internal Campy helpers not exposed via PostgREST (no API grants). Guest search availability lives in search_private (D8), not here.';


--
-- Name: campground_currency_lock_reason(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.campground_currency_lock_reason(p_campground_id uuid) RETURNS text
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  IF p_campground_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.bookings AS b
    INNER JOIN public.sites AS s ON s.id = b.site_id
    WHERE s.campground_id = p_campground_id
  ) THEN
    RETURN 'bookings';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.sites AS s
    WHERE s.campground_id = p_campground_id
  ) THEN
    RETURN 'sites';
  END IF;

  RETURN NULL;
END;
$$;


--
-- Name: FUNCTION campground_currency_lock_reason(p_campground_id uuid); Type: COMMENT; Schema: private; Owner: -
--

COMMENT ON FUNCTION private.campground_currency_lock_reason(p_campground_id uuid) IS 'Internal currency-lock reason (bookings first, else sites). Trigger-only; not granted to API roles (#52).';


--
-- Name: grant_profiles_authenticated_update_allowlist(text[]); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.grant_profiles_authenticated_update_allowlist(p_expected_editable text[]) RETURNS text[]
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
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


--
-- Name: FUNCTION grant_profiles_authenticated_update_allowlist(p_expected_editable text[]); Type: COMMENT; Schema: private; Owner: -
--

COMMENT ON FUNCTION private.grant_profiles_authenticated_update_allowlist(p_expected_editable text[]) IS 'Fail-closed: GRANT UPDATE (expected_editable ∩ live) on public.profiles TO authenticated. Unexpected live cols RAISE. known_server_cols includes deleted_at + legacy notification_preferences (B6 #100; guest writes use email_booking_updates).';


--
-- Name: park_media_object_path_from_public_url(text, text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.park_media_object_path_from_public_url(p_url text, p_project_url text) RETURNS text
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE
  v_url text;
  v_base text;
  v_url_origin text;
  v_base_origin text;
  v_pathname text;
  v_encoded text;
  v_path text;
  v_prefix constant text := '/storage/v1/object/public/park-media/';
BEGIN
  IF p_url IS NULL OR p_project_url IS NULL THEN
    RETURN NULL;
  END IF;

  v_url := btrim(p_url);
  v_base := btrim(p_project_url);
  IF v_url = '' OR v_base = '' THEN
    RETURN NULL;
  END IF;

  -- Stricter than JS `new URL().origin` (no default-port / userinfo normalize).
  -- Mismatch -> NULL -> sweep aborts (fail-closed); do not loosen toward fail-open.
  v_url_origin := (regexp_match(v_url, '^(https?://[^/?#]+)', 'i'))[1];
  v_base_origin := (regexp_match(v_base, '^(https?://[^/?#]+)', 'i'))[1];
  IF v_url_origin IS NULL OR v_base_origin IS NULL THEN
    RETURN NULL;
  END IF;
  IF lower(v_url_origin) <> lower(v_base_origin) THEN
    RETURN NULL;
  END IF;

  v_pathname := (regexp_match(v_url, '^https?://[^/?#]+(/[^?#]*)', 'i'))[1];
  IF v_pathname IS NULL OR position(v_prefix in v_pathname) <> 1 THEN
    RETURN NULL;
  END IF;

  v_encoded := substr(v_pathname, char_length(v_prefix) + 1);
  IF v_encoded IS NULL OR v_encoded = '' THEN
    RETURN NULL;
  END IF;

  v_path := private.uri_percent_decode(v_encoded);
  IF v_path IS NULL OR v_path = '' OR position('..' in v_path) > 0 THEN
    RETURN NULL;
  END IF;

  RETURN v_path;
END;
$$;


--
-- Name: park_media_referenced_url_paths(text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.park_media_referenced_url_paths(p_project_url text) RETURNS TABLE(url text, path text)
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT
    u.url,
    private.park_media_object_path_from_public_url(u.url, p_project_url) AS path
  FROM (
    SELECT btrim(c.cover_photo) AS url
    FROM public.campgrounds AS c
    WHERE c.cover_photo IS NOT NULL
      AND btrim(c.cover_photo) <> ''
    UNION ALL
    SELECT btrim(p.photo) AS url
    FROM public.sites AS s
    CROSS JOIN LATERAL unnest(coalesce(s.photos, '{}'::text[])) AS p(photo)
    WHERE btrim(p.photo) <> ''
  ) AS u;
$$;


--
-- Name: uri_percent_decode(text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.uri_percent_decode(p_value text) RETURNS text
    LANGUAGE plpgsql IMMUTABLE STRICT
    SET search_path TO ''
    AS $_$
DECLARE
  v_out bytea := '\x'::bytea;
  v_i int := 1;
  v_len int := char_length(p_value);
  v_c text;
  v_hex text;
BEGIN
  IF position('%' in p_value) = 0 THEN
    RETURN p_value;
  END IF;

  WHILE v_i <= v_len LOOP
    v_c := substr(p_value, v_i, 1);
    IF v_c = '%' THEN
      -- Incomplete escape (e.g. trailing '%' or '%2') - JS decodeURIComponent throws.
      IF v_i + 2 > v_len THEN
        RETURN NULL;
      END IF;
      v_hex := substr(p_value, v_i + 1, 2);
      IF v_hex ~ '^[0-9A-Fa-f]{2}$' THEN
        v_out := v_out || decode(v_hex, 'hex');
        v_i := v_i + 3;
        CONTINUE;
      END IF;
      RETURN NULL;
    END IF;
    v_out := v_out || convert_to(v_c, 'UTF8');
    v_i := v_i + 1;
  END LOOP;

  RETURN convert_from(v_out, 'UTF8');
EXCEPTION
  WHEN OTHERS THEN
    RETURN NULL;
END;
$_$;


--
-- PostgreSQL database dump complete
--




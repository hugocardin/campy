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
-- Name: search_private; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA search_private;


--
-- Name: SCHEMA search_private; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA search_private IS 'Guest search helpers (D8). USAGE for anon/authenticated; not PostgREST-exposed. Keep other internal helpers in private (no guest USAGE).';


--
-- Name: site_stay_is_free(uuid, date, date); Type: FUNCTION; Schema: search_private; Owner: -
--

CREATE FUNCTION search_private.site_stay_is_free(p_site_id uuid, p_check_in date, p_check_out date) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT
    p_site_id IS NOT NULL
    AND p_check_in IS NOT NULL
    AND p_check_out IS NOT NULL
    AND p_check_out > p_check_in
    AND (p_check_out - p_check_in) <= public.booking_max_nights()
    AND EXISTS (
      SELECT 1
      FROM public.sites AS s
      JOIN public.campgrounds AS c ON c.id = s.campground_id
      WHERE s.id = p_site_id
        AND c.active
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.bookings AS b
      WHERE b.site_id = p_site_id
        -- Literals match bookings_no_overlap / seed pending=1 confirmed=2.
        AND b.status_id IN (1, 2)
        AND daterange(b.check_in, b.check_out, '[)')
            && daterange(p_check_in, p_check_out, '[)')
        AND (
          b.status_id = 2
          OR b.hold_expires_at IS NULL
          OR b.hold_expires_at > now()
        )
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.site_availability_blocks AS blk
      WHERE blk.site_id = p_site_id
        AND daterange(blk.starts_on, blk.ends_on, '[)')
            && daterange(p_check_in, p_check_out, '[)')
    );
$$;


--
-- Name: FUNCTION site_stay_is_free(p_site_id uuid, p_check_in date, p_check_out date); Type: COMMENT; Schema: search_private; Owner: -
--

COMMENT ON FUNCTION search_private.site_stay_is_free(p_site_id uuid, p_check_in date, p_check_out date) IS 'D8: true when site belongs to an active park and is free of live pending/confirmed bookings (expired holds ignored) and availability blocks for half-open [check_in, check_out). SECURITY DEFINER; boolean only. Not PostgREST-exposed (search_private). status_id IN (1, 2) matches bookings_no_overlap seed ids — migration guards those ids. EXECUTE for anon/authenticated only (no service_role; guest search path, #129).';


--
-- PostgreSQL database dump complete
--




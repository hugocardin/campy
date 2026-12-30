-- Issue 249: stop new public functions, and existing ones recreated with
-- DROP + CREATE, from receiving anon EXECUTE by default.
--
-- Postgres grants EXECUTE on every new function to PUBLIC. That built-in
-- default is global, so a per-schema revoke cannot remove it. Role postgres
-- also has per-schema public defaults that grant EXECUTE to anon,
-- authenticated, and service_role. This migration:
--   * ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS
--     FROM PUBLIC (global, no IN SCHEMA)
--   * ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE
--     EXECUTE ON FUNCTIONS FROM anon
-- Default grants to authenticated and service_role stay in place.
--
-- The global PUBLIC revoke also applies to new functions postgres creates in
-- other schemas, including private and search_private. Existing functions
-- keep their current grants. search_private.site_stay_is_free already has
-- explicit anon and authenticated grants. A future search_private helper
-- that guest search calls needs GRANT EXECUTE ... TO anon, authenticated.
--
-- Existing non-extension public functions outside the guest allowlist lose
-- anon EXECUTE and leftover PUBLIC EXECUTE. Before those revokes, the block
-- snapshots authenticated and service_role EXECUTE on every non-extension
-- public function and raises if either role's grant changes, including a
-- grant that existed only through PUBLIC. Guest RPCs and the INVOKER helpers
-- they call keep explicit anon EXECUTE.
--
-- Leave issues 198 and 249 open. Apply after merge. Do not apply to
-- shared/live Supabase from this PR.

BEGIN;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM anon;

DO $revoke$
DECLARE
  v_allowed text[] := ARRAY[
    -- Guest RPCs, SECURITY DEFINER
    'public.get_campground_booking_terms(uuid)',
    'public.list_guest_campground_seasonal(uuid)',
    'public.quote_nightly_site(uuid,date,date,integer,integer,smallint[],integer)',
    'public.search_seasonal_campgrounds(text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,integer,integer,smallint[],integer,text,double precision,double precision,double precision)',
    'public.search_seasonal_campgrounds_near(double precision,double precision,double precision,text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,integer,integer,smallint[],integer,text)',
    'public.seasonal_site_is_available(uuid,uuid)',
    -- Guest RPCs, SECURITY INVOKER
    'public.search_campgrounds(text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,date,date,integer,integer,smallint[],integer,text)',
    'public.search_campgrounds_near(double precision,double precision,double precision,text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,date,date,integer,integer,smallint[],integer,text)',
    'public.suggest_campgrounds(text,integer)',
    'public.list_public_campground_reviews(uuid,integer,timestamp with time zone,uuid)',
    'public.list_campground_province_raws()',
    -- INVOKER helpers guest RPCs call
    'public.campground_search_prepare()',
    'public.campground_matching_site_min_price(uuid,smallint[],text[],text,numeric,text,text[],numeric,date,date,integer,integer,smallint[],integer)',
    'public.campground_age_bands_snapshot(uuid)',
    'public.campground_is_pet_friendly(uuid)',
    'public.convert_currency_amount(numeric,text,text)',
    'public.currency_exchange_rate(text,text)',
    'public.seed_currency_exchange_rate(text,text)',
    'public.immutable_unaccent(text)',
    'public.fold_listing_key(text)',
    'public.normalize_campground_site_filter_params(smallint[],boolean,boolean,text,numeric,text,text[],numeric,date,date,integer)',
    'public.normalize_guest_amenity_ids(text[])',
    'public.normalize_listing_country(text)',
    'public.normalize_listing_currency(text)',
    'public.normalize_pet_count(integer)',
    'public.normalize_stay_party(integer,integer,smallint[])',
    'public.booking_child_ages_ok(smallint[])',
    'public.booking_max_nights()',
    'public.guest_count_min()',
    'public.guest_count_max()',
    'public.electricity_amp_values()',
    'public.stay_party_capacity_count(integer,integer,smallint[],jsonb)',
    'public.age_band_for_child(jsonb,integer)',
    'public.site_effective_nightly_price(numeric,jsonb,date,date,integer,integer,smallint[],jsonb,integer,numeric,text)',
    'public.site_stay_total_price(numeric,jsonb,date,date,integer,integer,smallint[],jsonb,integer,numeric,text)',
    'public.site_price_for_night(numeric,jsonb,date,integer,integer,smallint[],jsonb,integer,numeric,text)',
    'public.site_party_nightly_surcharge(jsonb,integer,integer,smallint[],jsonb)',
    'public.site_per_person_surcharge(jsonb,integer)',
    -- Index / CHECK helpers on tables anon can read
    'public.amenity_code_canonical_key(text)',
    'public.electricity_amps_valid(smallint[])'
  ];
  v_allowed_oids oid[];
  v_sig text;
  v_missing text;
  v_changed text;
  v_priv_oids oid[];
  v_authenticated_exec boolean[];
  v_service_role_exec boolean[];
BEGIN
  SELECT string_agg(wanted.signature, ', ' ORDER BY wanted.signature)
  INTO v_missing
  FROM unnest(v_allowed) AS wanted(signature)
  WHERE to_regprocedure(wanted.signature) IS NULL;

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'guest allowlist function missing: %', v_missing;
  END IF;

  SELECT array_agg(to_regprocedure(wanted.signature)::oid)
  INTO v_allowed_oids
  FROM unnest(v_allowed) AS wanted(signature);

  FOREACH v_sig IN ARRAY v_allowed LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon', v_sig);
  END LOOP;

  SELECT coalesce(array_agg(p.oid ORDER BY p.oid), '{}'),
         coalesce(
           array_agg(
             has_function_privilege('authenticated', p.oid, 'EXECUTE')
             ORDER BY p.oid
           ),
           '{}'
         ),
         coalesce(
           array_agg(
             has_function_privilege('service_role', p.oid, 'EXECUTE')
             ORDER BY p.oid
           ),
           '{}'
         )
  INTO v_priv_oids, v_authenticated_exec, v_service_role_exec
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND NOT EXISTS (
      SELECT 1
      FROM pg_depend AS d
      WHERE d.objid = p.oid
        AND d.classid = 'pg_proc'::regclass
        AND d.deptype = 'e'
    );

  FOR v_sig IN
    SELECT p.oid::regprocedure::text
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND NOT EXISTS (
        SELECT 1
        FROM pg_depend AS d
        WHERE d.objid = p.oid
          AND d.classid = 'pg_proc'::regclass
          AND d.deptype = 'e'
      )
      AND p.oid <> ALL (v_allowed_oids)
    ORDER BY 1
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', v_sig);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM anon', v_sig);
  END LOOP;

  SELECT string_agg(changed.signature, ', ' ORDER BY changed.signature)
  INTO v_changed
  FROM (
    SELECT snap.oid::regprocedure::text AS signature
    FROM unnest(
      v_priv_oids,
      v_authenticated_exec,
      v_service_role_exec
    ) AS snap(oid, authenticated_exec, service_role_exec)
    WHERE has_function_privilege('authenticated', snap.oid, 'EXECUTE')
          IS DISTINCT FROM snap.authenticated_exec
       OR has_function_privilege('service_role', snap.oid, 'EXECUTE')
          IS DISTINCT FROM snap.service_role_exec
  ) AS changed;

  IF v_changed IS NOT NULL THEN
    RAISE EXCEPTION
      'authenticated or service_role EXECUTE changed on existing public functions: %',
      v_changed;
  END IF;
END;
$revoke$;

COMMIT;

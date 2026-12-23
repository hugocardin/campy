-- Issue 194 slice 1: listing country CA / US / MX on campgrounds.
-- Backfill existing Canadian rows (including free-text "Canada") to CA.
-- Leave issue 194 open (slice 2 is separate). No park-ops form or search UI.
-- Do not apply this migration to the shared Supabase project from the agent.

BEGIN;

-- ---------------------------------------------------------------------------
-- Fold + country / region / postal helpers (keep in sync with lib/countries.ts)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fold_listing_key(raw text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN raw IS NULL THEN NULL
    ELSE lower(
      regexp_replace(
        public.immutable_unaccent(btrim(raw)),
        '[^a-zA-Z0-9]',
        '',
        'g'
      )
    )
  END;
$$;

COMMENT ON FUNCTION public.fold_listing_key(text) IS
  'Accent/punctuation fold for listing country and region aliases (#194).';

REVOKE ALL ON FUNCTION public.fold_listing_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fold_listing_key(text)
  TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.normalize_listing_country(code text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT CASE public.fold_listing_key(code)
    WHEN 'ca' THEN 'CA'
    WHEN 'can' THEN 'CA'
    WHEN 'canada' THEN 'CA'
    WHEN 'us' THEN 'US'
    WHEN 'usa' THEN 'US'
    WHEN 'unitedstates' THEN 'US'
    WHEN 'unitedstatesofamerica' THEN 'US'
    WHEN 'etatsunis' THEN 'US'
    WHEN 'estadosunidos' THEN 'US'
    WHEN 'mx' THEN 'MX'
    WHEN 'mex' THEN 'MX'
    WHEN 'mexico' THEN 'MX'
    WHEN 'mexique' THEN 'MX'
    ELSE NULL
  END;
$$;

COMMENT ON FUNCTION public.normalize_listing_country(text) IS
  'Listing countries CA/US/MX (#194). NULL = missing/invalid. '
  'Keep in sync with lib/countries.ts parseCountryCode.';

REVOKE ALL ON FUNCTION public.normalize_listing_country(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.normalize_listing_country(text)
  TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.normalize_listing_region(
  p_country text,
  p_region text
)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT r.code
  FROM (
    VALUES
      ('CA', 'AB', 'ab'),
      ('CA', 'AB', 'alberta'),
      ('CA', 'AB', 'alta'),
      ('CA', 'BC', 'bc'),
      ('CA', 'BC', 'britishcolumbia'),
      ('CA', 'BC', 'cb'),
      ('CA', 'BC', 'colombiebritannique'),
      ('CA', 'BC', 'columbiabritanica'),
      ('CA', 'MB', 'man'),
      ('CA', 'MB', 'manitoba'),
      ('CA', 'MB', 'mb'),
      ('CA', 'NB', 'nb'),
      ('CA', 'NB', 'newbrunswick'),
      ('CA', 'NB', 'nouveaubrunswick'),
      ('CA', 'NB', 'nuevobrunswick'),
      ('CA', 'NL', 'newfoundland'),
      ('CA', 'NL', 'newfoundlandandlabrador'),
      ('CA', 'NL', 'newfoundlandlabrador'),
      ('CA', 'NL', 'nf'),
      ('CA', 'NL', 'nfld'),
      ('CA', 'NL', 'nl'),
      ('CA', 'NL', 'terranovaylabrador'),
      ('CA', 'NL', 'terreneuve'),
      ('CA', 'NL', 'terreneuveetlabrador'),
      ('CA', 'NL', 'tnl'),
      ('CA', 'NS', 'nouvelleecosse'),
      ('CA', 'NS', 'novascotia'),
      ('CA', 'NS', 'ns'),
      ('CA', 'NS', 'nuevaescocia'),
      ('CA', 'NT', 'northwestterritories'),
      ('CA', 'NT', 'nt'),
      ('CA', 'NT', 'nwt'),
      ('CA', 'NT', 'territoiresdunordouest'),
      ('CA', 'NT', 'territoriosdelnoroeste'),
      ('CA', 'NU', 'nu'),
      ('CA', 'NU', 'nunavut'),
      ('CA', 'ON', 'on'),
      ('CA', 'ON', 'ont'),
      ('CA', 'ON', 'ontario'),
      ('CA', 'PE', 'ileduprinceedouard'),
      ('CA', 'PE', 'isladelprincipeeduardo'),
      ('CA', 'PE', 'pe'),
      ('CA', 'PE', 'pei'),
      ('CA', 'PE', 'princeedwardisland'),
      ('CA', 'QC', 'pq'),
      ('CA', 'QC', 'provincedequebec'),
      ('CA', 'QC', 'qc'),
      ('CA', 'QC', 'que'),
      ('CA', 'QC', 'quebec'),
      ('CA', 'SK', 'sask'),
      ('CA', 'SK', 'saskatchewan'),
      ('CA', 'SK', 'sk'),
      ('CA', 'YT', 'territoireduyukon'),
      ('CA', 'YT', 'yt'),
      ('CA', 'YT', 'yukon'),
      ('CA', 'YT', 'yukonterritory'),
      ('US', 'AL', 'al'),
      ('US', 'AL', 'alabama'),
      ('US', 'AK', 'ak'),
      ('US', 'AK', 'alaska'),
      ('US', 'AZ', 'arizona'),
      ('US', 'AZ', 'az'),
      ('US', 'AR', 'ar'),
      ('US', 'AR', 'arkansas'),
      ('US', 'CA', 'ca'),
      ('US', 'CA', 'california'),
      ('US', 'CA', 'californie'),
      ('US', 'CO', 'co'),
      ('US', 'CO', 'colorado'),
      ('US', 'CT', 'connecticut'),
      ('US', 'CT', 'ct'),
      ('US', 'DE', 'de'),
      ('US', 'DE', 'delaware'),
      ('US', 'DC', 'dc'),
      ('US', 'DC', 'districtdecolumbia'),
      ('US', 'DC', 'districtofcolumbia'),
      ('US', 'DC', 'distritodecolumbia'),
      ('US', 'DC', 'washingtondc'),
      ('US', 'FL', 'fl'),
      ('US', 'FL', 'florida'),
      ('US', 'FL', 'floride'),
      ('US', 'GA', 'ga'),
      ('US', 'GA', 'georgia'),
      ('US', 'GA', 'georgie'),
      ('US', 'HI', 'hawai'),
      ('US', 'HI', 'hawaii'),
      ('US', 'HI', 'hi'),
      ('US', 'ID', 'id'),
      ('US', 'ID', 'idaho'),
      ('US', 'IL', 'il'),
      ('US', 'IL', 'illinois'),
      ('US', 'IN', 'in'),
      ('US', 'IN', 'indiana'),
      ('US', 'IA', 'ia'),
      ('US', 'IA', 'iowa'),
      ('US', 'KS', 'kansas'),
      ('US', 'KS', 'ks'),
      ('US', 'KY', 'kentucky'),
      ('US', 'KY', 'ky'),
      ('US', 'LA', 'la'),
      ('US', 'LA', 'louisiana'),
      ('US', 'LA', 'louisiane'),
      ('US', 'LA', 'luisiana'),
      ('US', 'ME', 'maine'),
      ('US', 'ME', 'me'),
      ('US', 'MD', 'maryland'),
      ('US', 'MD', 'md'),
      ('US', 'MA', 'ma'),
      ('US', 'MA', 'massachusetts'),
      ('US', 'MI', 'mi'),
      ('US', 'MI', 'michigan'),
      ('US', 'MN', 'minnesota'),
      ('US', 'MN', 'mn'),
      ('US', 'MS', 'misisipi'),
      ('US', 'MS', 'mississippi'),
      ('US', 'MS', 'ms'),
      ('US', 'MO', 'missouri'),
      ('US', 'MO', 'misuri'),
      ('US', 'MO', 'mo'),
      ('US', 'MT', 'montana'),
      ('US', 'MT', 'mt'),
      ('US', 'NE', 'ne'),
      ('US', 'NE', 'nebraska'),
      ('US', 'NV', 'nevada'),
      ('US', 'NV', 'nv'),
      ('US', 'NH', 'newhampshire'),
      ('US', 'NH', 'nh'),
      ('US', 'NH', 'nuevohampshire'),
      ('US', 'NJ', 'newjersey'),
      ('US', 'NJ', 'nj'),
      ('US', 'NJ', 'nuevajersey'),
      ('US', 'NM', 'newmexico'),
      ('US', 'NM', 'nm'),
      ('US', 'NM', 'nouveaumexique'),
      ('US', 'NM', 'nuevomexico'),
      ('US', 'NY', 'newyork'),
      ('US', 'NY', 'nuevayork'),
      ('US', 'NY', 'ny'),
      ('US', 'NC', 'carolinadelnorte'),
      ('US', 'NC', 'carolinedunord'),
      ('US', 'NC', 'nc'),
      ('US', 'NC', 'northcarolina'),
      ('US', 'ND', 'dakotadelnorte'),
      ('US', 'ND', 'dakotadunord'),
      ('US', 'ND', 'nd'),
      ('US', 'ND', 'northdakota'),
      ('US', 'OH', 'oh'),
      ('US', 'OH', 'ohio'),
      ('US', 'OK', 'ok'),
      ('US', 'OK', 'oklahoma'),
      ('US', 'OR', 'or'),
      ('US', 'OR', 'oregon'),
      ('US', 'PA', 'pa'),
      ('US', 'PA', 'pennsylvania'),
      ('US', 'PA', 'pennsylvanie'),
      ('US', 'PA', 'pensilvania'),
      ('US', 'RI', 'rhodeisland'),
      ('US', 'RI', 'ri'),
      ('US', 'SC', 'carolinadelsur'),
      ('US', 'SC', 'carolinedusud'),
      ('US', 'SC', 'sc'),
      ('US', 'SC', 'southcarolina'),
      ('US', 'SD', 'dakotadelsur'),
      ('US', 'SD', 'dakotadusud'),
      ('US', 'SD', 'sd'),
      ('US', 'SD', 'southdakota'),
      ('US', 'TN', 'tennessee'),
      ('US', 'TN', 'tn'),
      ('US', 'TX', 'texas'),
      ('US', 'TX', 'tx'),
      ('US', 'UT', 'ut'),
      ('US', 'UT', 'utah'),
      ('US', 'VT', 'vermont'),
      ('US', 'VT', 'vt'),
      ('US', 'VA', 'va'),
      ('US', 'VA', 'virginia'),
      ('US', 'VA', 'virginie'),
      ('US', 'WA', 'wa'),
      ('US', 'WA', 'washington'),
      ('US', 'WA', 'washingtonstate'),
      ('US', 'WV', 'virginiaoccidental'),
      ('US', 'WV', 'virginieoccidentale'),
      ('US', 'WV', 'westvirginia'),
      ('US', 'WV', 'wv'),
      ('US', 'WI', 'wi'),
      ('US', 'WI', 'wisconsin'),
      ('US', 'WY', 'wy'),
      ('US', 'WY', 'wyoming'),
      ('MX', 'AGU', 'agu'),
      ('MX', 'AGU', 'aguascalientes'),
      ('MX', 'BCN', 'bajacalifornia'),
      ('MX', 'BCN', 'bassecalifornie'),
      ('MX', 'BCN', 'bcn'),
      ('MX', 'BCS', 'bajacaliforniasur'),
      ('MX', 'BCS', 'bassecaliforniedusud'),
      ('MX', 'BCS', 'bcs'),
      ('MX', 'CAM', 'cam'),
      ('MX', 'CAM', 'campeche'),
      ('MX', 'CHP', 'chiapas'),
      ('MX', 'CHP', 'chp'),
      ('MX', 'CHH', 'chh'),
      ('MX', 'CHH', 'chihuahua'),
      ('MX', 'CMX', 'cdmx'),
      ('MX', 'CMX', 'ciudaddemexico'),
      ('MX', 'CMX', 'cmx'),
      ('MX', 'CMX', 'df'),
      ('MX', 'CMX', 'distritofederal'),
      ('MX', 'CMX', 'mexicocity'),
      ('MX', 'CMX', 'villedemexico'),
      ('MX', 'COA', 'coa'),
      ('MX', 'COA', 'coahuila'),
      ('MX', 'COA', 'coahuiladezaragoza'),
      ('MX', 'COL', 'col'),
      ('MX', 'COL', 'colima'),
      ('MX', 'DUR', 'dur'),
      ('MX', 'DUR', 'durango'),
      ('MX', 'GUA', 'gua'),
      ('MX', 'GUA', 'guanajuato'),
      ('MX', 'GRO', 'gro'),
      ('MX', 'GRO', 'guerrero'),
      ('MX', 'HID', 'hid'),
      ('MX', 'HID', 'hidalgo'),
      ('MX', 'JAL', 'jal'),
      ('MX', 'JAL', 'jalisco'),
      ('MX', 'MEX', 'edomex'),
      ('MX', 'MEX', 'estadodemexico'),
      ('MX', 'MEX', 'etatdemexico'),
      ('MX', 'MEX', 'mex'),
      ('MX', 'MEX', 'mexico'),
      ('MX', 'MEX', 'mexicostate'),
      ('MX', 'MIC', 'mic'),
      ('MX', 'MIC', 'michoacan'),
      ('MX', 'MIC', 'michoacandeocampo'),
      ('MX', 'MOR', 'mor'),
      ('MX', 'MOR', 'morelos'),
      ('MX', 'NAY', 'nay'),
      ('MX', 'NAY', 'nayarit'),
      ('MX', 'NLE', 'nle'),
      ('MX', 'NLE', 'nuevoleon'),
      ('MX', 'OAX', 'oax'),
      ('MX', 'OAX', 'oaxaca'),
      ('MX', 'PUE', 'pue'),
      ('MX', 'PUE', 'puebla'),
      ('MX', 'QUE', 'que'),
      ('MX', 'QUE', 'queretaro'),
      ('MX', 'ROO', 'quintanaroo'),
      ('MX', 'ROO', 'roo'),
      ('MX', 'SLP', 'sanluispotosi'),
      ('MX', 'SLP', 'slp'),
      ('MX', 'SIN', 'sin'),
      ('MX', 'SIN', 'sinaloa'),
      ('MX', 'SON', 'son'),
      ('MX', 'SON', 'sonora'),
      ('MX', 'TAB', 'tab'),
      ('MX', 'TAB', 'tabasco'),
      ('MX', 'TAM', 'tam'),
      ('MX', 'TAM', 'tamaulipas'),
      ('MX', 'TLA', 'tla'),
      ('MX', 'TLA', 'tlaxcala'),
      ('MX', 'VER', 'ver'),
      ('MX', 'VER', 'veracruz'),
      ('MX', 'VER', 'veracruzdeignaciodelallave'),
      ('MX', 'YUC', 'yuc'),
      ('MX', 'YUC', 'yucatan'),
      ('MX', 'ZAC', 'zac'),
      ('MX', 'ZAC', 'zacatecas')
  ) AS r(country, code, alias_folded)
  WHERE r.country = public.normalize_listing_country(p_country)
    AND r.alias_folded = public.fold_listing_key(p_region)
  LIMIT 1;
$$;

COMMENT ON FUNCTION public.normalize_listing_region(text, text) IS
  'Canonical subdivision code for a listing country (#194). NULL = invalid. '
  'Keep in sync with lib/countries.ts resolveRegionCode.';

REVOKE ALL ON FUNCTION public.normalize_listing_region(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.normalize_listing_region(text, text)
  TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.normalize_listing_postal(
  p_country text,
  p_postal text
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
DECLARE
  v_country text := public.normalize_listing_country(p_country);
  v_raw text := btrim(coalesce(p_postal, ''));
  v_compact text;
  v_digits text;
BEGIN
  IF v_country IS NULL OR v_raw = '' THEN
    RETURN NULL;
  END IF;

  IF v_country = 'CA' THEN
    IF upper(v_raw) !~ '^[A-Z0-9]{3}[ -]?[A-Z0-9]{3}$' THEN
      RETURN NULL;
    END IF;
    v_compact := upper(regexp_replace(v_raw, '[ -]', '', 'g'));
    IF v_compact ~ '^[ABCEGHJ-NPRSTVXY][0-9][ABCEGHJ-NPRSTV-Z][0-9][ABCEGHJ-NPRSTV-Z][0-9]$' THEN
      RETURN substr(v_compact, 1, 3) || ' ' || substr(v_compact, 4, 3);
    END IF;
    RETURN NULL;
  END IF;

  IF v_country = 'US' THEN
    IF v_raw !~ '^[0-9]{5}([ -]?[0-9]{4})?$' THEN
      RETURN NULL;
    END IF;
    v_digits := regexp_replace(v_raw, '[ -]', '', 'g');
    IF v_digits ~ '^[0-9]{5}$' THEN
      RETURN v_digits;
    END IF;
    IF v_digits ~ '^[0-9]{9}$' THEN
      RETURN substr(v_digits, 1, 5) || '-' || substr(v_digits, 6, 4);
    END IF;
    RETURN NULL;
  END IF;

  IF v_raw !~ '^[0-9]{5}$' THEN
    RETURN NULL;
  END IF;
  RETURN v_raw;
END;
$$;

COMMENT ON FUNCTION public.normalize_listing_postal(text, text) IS
  'Canonical postal/ZIP for CA/US/MX (#194). NULL = invalid. '
  'Keep in sync with lib/countries.ts normalizePostalCode / isValidPostalCode.';

REVOKE ALL ON FUNCTION public.normalize_listing_postal(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.normalize_listing_postal(text, text)
  TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_valid_listing_postal(
  p_country text,
  p_postal text
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT public.normalize_listing_postal(p_country, p_postal) IS NOT NULL;
$$;

COMMENT ON FUNCTION public.is_valid_listing_postal(text, text) IS
  'True when postal/ZIP matches the listing country (#194).';

REVOKE ALL ON FUNCTION public.is_valid_listing_postal(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_valid_listing_postal(text, text)
  TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Backfill + constrain campgrounds.country
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.campgrounds AS c
    WHERE c.country IS NOT NULL
      AND btrim(c.country) <> ''
      AND public.normalize_listing_country(c.country) IS NULL
  ) THEN
    RAISE EXCEPTION
      'campgrounds.country has values that cannot map to CA, US, or MX';
  END IF;
END $$;

UPDATE public.campgrounds AS c
SET
  country = coalesce(public.normalize_listing_country(c.country), 'CA'),
  province = CASE
    WHEN c.province IS NULL OR btrim(c.province) = '' THEN c.province
    ELSE coalesce(
      public.normalize_listing_region(
        coalesce(public.normalize_listing_country(c.country), 'CA'),
        c.province
      ),
      c.province
    )
  END
WHERE
  c.country IS DISTINCT FROM coalesce(public.normalize_listing_country(c.country), 'CA')
  OR (
    c.province IS NOT NULL
    AND btrim(c.province) <> ''
    AND public.normalize_listing_region(
      coalesce(public.normalize_listing_country(c.country), 'CA'),
      c.province
    ) IS NOT NULL
    AND c.province IS DISTINCT FROM public.normalize_listing_region(
      coalesce(public.normalize_listing_country(c.country), 'CA'),
      c.province
    )
  );

ALTER TABLE public.campgrounds
  ALTER COLUMN country SET DEFAULT 'CA';

ALTER TABLE public.campgrounds
  ALTER COLUMN country SET NOT NULL;

ALTER TABLE public.campgrounds
  DROP CONSTRAINT IF EXISTS campgrounds_country_check;

ALTER TABLE public.campgrounds
  ADD CONSTRAINT campgrounds_country_check
  CHECK (public.normalize_listing_country(country) IS NOT DISTINCT FROM country);

COMMENT ON COLUMN public.campgrounds.country IS
  'ISO 3166-1 alpha-2 listing country: CA, US, or MX (#194). '
  'Existing Canadian rows backfilled to CA. Default CA.';

COMMENT ON CONSTRAINT campgrounds_country_check ON public.campgrounds IS
  'country must already be a canonical CA/US/MX code (normalize_listing_country).';

-- ---------------------------------------------------------------------------
-- Write trigger: canonicalize country + known regions; reject unknowns
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.campgrounds_normalize_listing_location()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_country text;
  v_region text;
BEGIN
  IF NEW.country IS NULL OR btrim(NEW.country) = '' THEN
    v_country := 'CA';
  ELSE
    v_country := public.normalize_listing_country(NEW.country);
  END IF;

  IF v_country IS NULL THEN
    RAISE EXCEPTION 'campgrounds country must be CA, US, or MX'
      USING ERRCODE = '23514',
        DETAIL = 'country_invalid';
  END IF;
  NEW.country := v_country;

  IF NEW.province IS NULL OR btrim(NEW.province) = '' THEN
    NEW.province := NULL;
  ELSE
    v_region := public.normalize_listing_region(NEW.country, NEW.province);
    IF v_region IS NULL THEN
      RAISE EXCEPTION 'campgrounds province must match the listing country'
        USING ERRCODE = '23514',
          DETAIL = 'region_invalid';
    END IF;
    NEW.province := v_region;
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.campgrounds_normalize_listing_location() IS
  'BEFORE INSERT/UPDATE: store canonical country CA/US/MX and subdivision '
  'codes (#194). Blank country defaults to CA. Unknown country or region fails.';

REVOKE ALL ON FUNCTION public.campgrounds_normalize_listing_location() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_campgrounds_normalize_listing_location
  ON public.campgrounds;
CREATE TRIGGER trg_campgrounds_normalize_listing_location
  BEFORE INSERT OR UPDATE OF country, province ON public.campgrounds
  FOR EACH ROW
  EXECUTE FUNCTION public.campgrounds_normalize_listing_location();

COMMIT;

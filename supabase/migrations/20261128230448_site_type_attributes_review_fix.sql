-- #67 / PR #78 review follow-ups (after 20261128230026 guest_filterable restore,
-- and after sibling 20261128225920 amps-only normalize strip).
-- Live schema_migrations version: 20261128230448.
--   * Fail-closed fine site-type filter when requested codes all drop out
--     (unknown / !guest_filterable): site_types_filter NULL → match nothing.
--   * Drop SET search_path on campground_matching_site_min_price so the
--     planner can inline (search RPCs already pin search_path='').
--   * Reject site_types attribute flips that leave existing sites invalid.
--   * Cap label_en / label_fr length (CHECK; app SITE_TYPE_LABEL_MAX_LENGTH).
-- Re-CREATE normalize with guest_filterable + fail-closed; no amps 20→15 remap.

-- ---------------------------------------------------------------------------
-- Labels: length caps (app SITE_TYPE_LABEL_MAX_LENGTH = 120)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'site_types_label_en_length'
      AND conrelid = 'public.site_types'::regclass
  ) THEN
    ALTER TABLE public.site_types
      ADD CONSTRAINT site_types_label_en_length
      CHECK (char_length(label_en) <= 120);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'site_types_label_fr_length'
      AND conrelid = 'public.site_types'::regclass
  ) THEN
    ALTER TABLE public.site_types
      ADD CONSTRAINT site_types_label_fr_length
      CHECK (char_length(label_fr) <= 120);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- site_types: refuse attribute changes that leave sites invalid
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.site_types_enforce_sites_compatible()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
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
        USING ERRCODE = 'check_violation';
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
        USING ERRCODE = 'check_violation';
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
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.site_types_enforce_sites_compatible() IS
  'BEFORE UPDATE of behaviour flags: refuse flips that leave existing sites '
  'invalid under sites_enforce_type_attributes (#67 / #78 review).';

DROP TRIGGER IF EXISTS site_types_enforce_sites_compatible ON public.site_types;

CREATE TRIGGER site_types_enforce_sites_compatible
  BEFORE UPDATE OF is_lodging, requires_max_rig, allows_driveway
  ON public.site_types
  FOR EACH ROW
  EXECUTE FUNCTION public.site_types_enforce_sites_compatible();

-- ---------------------------------------------------------------------------
-- Matching: fail-closed site types + no SET search_path (inlining)
-- ---------------------------------------------------------------------------
-- NULL p_site_types = fail closed (match nothing). Empty array = no type filter.
-- Default empty array so omitted args stay "no filter" (not fail-closed).
CREATE OR REPLACE FUNCTION public.campground_matching_site_min_price(
  p_campground_id uuid,
  p_amps_filter smallint[],
  p_required_codes text[],
  p_driveway_filter text,
  p_min_rig numeric,
  p_stay_kind text,
  p_site_types text[] DEFAULT ARRAY[]::text[],
  p_max_price numeric DEFAULT NULL
)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT min(s.price_per_night_base)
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
      p_max_price IS NULL
      OR s.price_per_night_base <= p_max_price
    );
$$;

COMMENT ON FUNCTION public.campground_matching_site_min_price(
  uuid, smallint[], text[], text, numeric, text, text[], numeric
) IS
  'MIN(price_per_night_base) over sites matching guest filters. Stay kind uses '
  'site_types.is_lodging (#67). NULL p_site_types = fail closed (match nothing); '
  'empty array = no type filter. No SET search_path so the planner can inline.';

-- Keep has_matching default aligned (empty = no type filter).
CREATE OR REPLACE FUNCTION public.campground_has_matching_site(
  p_campground_id uuid,
  p_amps_filter smallint[],
  p_required_codes text[],
  p_driveway_filter text,
  p_min_rig numeric,
  p_stay_kind text,
  p_site_types text[] DEFAULT ARRAY[]::text[],
  p_max_price numeric DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT public.campground_matching_site_min_price(
    p_campground_id,
    p_amps_filter,
    p_required_codes,
    p_driveway_filter,
    p_min_rig,
    p_stay_kind,
    p_site_types,
    p_max_price
  ) IS NOT NULL;
$$;

-- ---------------------------------------------------------------------------
-- Normalize: guest_filterable + fail-closed site_types_filter
-- ---------------------------------------------------------------------------
-- NULL site_types_filter = requested types all dropped → match nothing.
-- Empty array = no type filter (no require / empty / abuse >16).
CREATE OR REPLACE FUNCTION public.normalize_campground_site_filter_params(
  require_amps smallint[],
  require_water boolean,
  require_sewer boolean,
  require_driveway_type text,
  min_rig_length numeric,
  stay_kind text,
  require_site_types text[] DEFAULT NULL,
  max_price numeric DEFAULT NULL
)
RETURNS TABLE (
  amps_filter smallint[],
  required_codes text[],
  driveway_filter text,
  min_rig numeric,
  stay_kind_norm text,
  site_types_filter text[],
  max_price_norm numeric,
  has_site_filters boolean
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT
    n.amps_filter,
    n.required_codes,
    n.driveway_filter,
    n.min_rig,
    n.stay_kind_norm,
    n.site_types_filter,
    n.max_price_norm,
    (
      cardinality(n.amps_filter) > 0
      OR cardinality(n.required_codes) > 0
      OR n.driveway_filter IS NOT NULL
      OR n.min_rig IS NOT NULL
      OR n.stay_kind_norm IS NOT NULL
      OR n.site_types_filter IS NULL
      OR cardinality(n.site_types_filter) > 0
      OR n.max_price_norm IS NOT NULL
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
        -- Oversized input disables the filter (abuse / DoS), not an error.
        WHEN cardinality(require_site_types) > 16 THEN ARRAY[]::text[]
        ELSE (
          -- No coalesce: NULL when every code is unknown or !guest_filterable
          -- (fail closed; matching treats NULL as match nothing).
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
      END AS max_price_norm
  ) AS n;
$$;

COMMENT ON FUNCTION public.normalize_campground_site_filter_params(
  smallint[], boolean, boolean, text, numeric, text, text[], numeric
) IS
  'Normalize guest site filters (#24/#27/#40/#67/#78). Site-type codes must '
  'exist and be guest_filterable; if none survive, site_types_filter is NULL '
  '(fail closed). No legacy amps 20→15 remap.';

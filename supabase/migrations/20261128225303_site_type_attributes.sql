-- Issue #67: move site-type attributes off hard-coded code lists onto
-- site_types columns. SQL trigger + search matching / normalize read flags;
-- seed TENT / RV / RV_AND_TENT / LODGING with today's behaviour.

-- ---------------------------------------------------------------------------
-- Columns + seed defaults
-- ---------------------------------------------------------------------------
ALTER TABLE public.site_types
  ADD COLUMN IF NOT EXISTS is_lodging boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS requires_max_rig boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS allows_driveway boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS guest_filterable boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS label_en text,
  ADD COLUMN IF NOT EXISTS label_fr text;

UPDATE public.site_types AS st
SET
  is_lodging = v.is_lodging,
  requires_max_rig = v.requires_max_rig,
  allows_driveway = v.allows_driveway,
  guest_filterable = v.guest_filterable,
  label_en = v.label_en,
  label_fr = v.label_fr
FROM (
  VALUES
    ('TENT', false, false, true, true, 'Tent', 'Tente'),
    ('RV', false, true, true, true, 'RV', 'VR'),
    ('RV_AND_TENT', false, true, true, true, 'RV and tent', 'VR et tente'),
    ('LODGING', true, false, false, true, 'Cabin / lodging', 'Chalet / hébergement')
) AS v(
  code,
  is_lodging,
  requires_max_rig,
  allows_driveway,
  guest_filterable,
  label_en,
  label_fr
)
WHERE st.code = v.code;

-- Any non-seeded rows (custom codes): TENT-like attrs, not guest-filterable;
-- labels fall back to the code until an admin sets them.
UPDATE public.site_types
SET
  label_en = coalesce(nullif(btrim(label_en), ''), code),
  label_fr = coalesce(nullif(btrim(label_fr), ''), code)
WHERE label_en IS NULL
   OR btrim(label_en) = ''
   OR label_fr IS NULL
   OR btrim(label_fr) = '';

ALTER TABLE public.site_types
  ALTER COLUMN label_en SET NOT NULL,
  ALTER COLUMN label_fr SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'site_types_label_en_nonempty'
      AND conrelid = 'public.site_types'::regclass
  ) THEN
    ALTER TABLE public.site_types
      ADD CONSTRAINT site_types_label_en_nonempty
      CHECK (length(btrim(label_en)) > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'site_types_label_fr_nonempty'
      AND conrelid = 'public.site_types'::regclass
  ) THEN
    ALTER TABLE public.site_types
      ADD CONSTRAINT site_types_label_fr_nonempty
      CHECK (length(btrim(label_fr)) > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'site_types_lodging_attrs_consistent'
      AND conrelid = 'public.site_types'::regclass
  ) THEN
    ALTER TABLE public.site_types
      ADD CONSTRAINT site_types_lodging_attrs_consistent
      CHECK (
        NOT is_lodging
        OR (NOT requires_max_rig AND NOT allows_driveway)
      );
  END IF;
END $$;

COMMENT ON COLUMN public.site_types.is_lodging IS
  'Guest stay=lodging vs camping; sites of lodging types forbid max_rig/driveway.';
COMMENT ON COLUMN public.site_types.requires_max_rig IS
  'When true, sites must have max_rig_length > 0 (RV / RV_AND_TENT).';
COMMENT ON COLUMN public.site_types.allows_driveway IS
  'When false, sites.driveway_type must be null.';
COMMENT ON COLUMN public.site_types.guest_filterable IS
  'When true, code may appear in guest fine site-type search filters.';
COMMENT ON COLUMN public.site_types.label_en IS
  'English display label (admin + guest UI).';
COMMENT ON COLUMN public.site_types.label_fr IS
  'French display label (admin + guest UI).';

-- ---------------------------------------------------------------------------
-- Trigger: enforce site attrs from columns (not code lists)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sites_enforce_type_attributes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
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

COMMENT ON FUNCTION public.sites_enforce_type_attributes() IS
  'BEFORE INSERT/UPDATE: lodging → null max_rig; requires_max_rig → max_rig > 0; !allows_driveway → null driveway. Reads site_types columns (#67).';

-- ---------------------------------------------------------------------------
-- Search matching: stay kind via is_lodging
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.campground_matching_site_min_price(
  p_campground_id uuid,
  p_amps_filter smallint[],
  p_required_codes text[],
  p_driveway_filter text,
  p_min_rig numeric,
  p_stay_kind text,
  p_site_types text[] DEFAULT NULL,
  p_max_price numeric DEFAULT NULL
)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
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
      p_site_types IS NULL
      OR cardinality(p_site_types) = 0
      OR st.code = ANY (p_site_types)
    )
    AND (
      p_max_price IS NULL
      OR s.price_per_night_base <= p_max_price
    );
$$;

COMMENT ON FUNCTION public.campground_matching_site_min_price(
  uuid, smallint[], text[], text, numeric, text, text[], numeric
) IS
  'MIN(price_per_night_base) over sites matching guest filters. Stay kind uses site_types.is_lodging (#67).';

-- ---------------------------------------------------------------------------
-- Normalize: only guest_filterable codes enter site_types_filter
-- ---------------------------------------------------------------------------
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
      OR cardinality(n.site_types_filter) > 0
      OR n.max_price_norm IS NOT NULL
    ) AS has_site_filters
  FROM (
    SELECT
      CASE
        WHEN require_amps IS NULL THEN ARRAY[]::smallint[]
        ELSE coalesce(
          (
            SELECT array_agg(DISTINCT remapped ORDER BY remapped)
            FROM (
              SELECT
                CASE
                  WHEN v = 20 THEN 15::smallint
                  ELSE v
                END AS remapped
              FROM unnest(require_amps) AS v
            ) AS raw
            WHERE remapped = 0
               OR remapped = ANY (public.electricity_amp_values())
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
        ELSE coalesce(
          (
            SELECT array_agg(DISTINCT upper(btrim(c)) ORDER BY upper(btrim(c)))
            FROM unnest(require_site_types) AS c
            WHERE EXISTS (
              SELECT 1
              FROM public.site_types AS st
              WHERE st.code = upper(btrim(c))
                AND st.guest_filterable
            )
          ),
          ARRAY[]::text[]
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
  'Normalize guest site filters. Site-type codes must exist and be guest_filterable (#67). Remaps legacy require_amps 20→15.';

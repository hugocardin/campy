-- Issue 90 slice 1: atomic park-ops bulk pricing-rule and availability-block
-- RPCs, plus an audit log of applied bulk changes.
-- Leave the issue open. Apply this file only after merge.
-- Do not apply to shared/live Supabase from this PR.
-- Timestamp sits after 20261224080000_messaging_pagination.sql.

BEGIN;

-- Adjacent bulk updates need the overlap check deferred until commit.
-- INITIALLY IMMEDIATE keeps single-row writes checking immediately.
ALTER TABLE public.site_availability_blocks
  DROP CONSTRAINT IF EXISTS site_availability_blocks_no_overlap;
ALTER TABLE public.site_availability_blocks
  ADD CONSTRAINT site_availability_blocks_no_overlap
  EXCLUDE USING gist (
    site_id WITH =,
    daterange(starts_on, ends_on, '[)') WITH &&
  )
  DEFERRABLE INITIALLY IMMEDIATE;

COMMENT ON CONSTRAINT site_availability_blocks_no_overlap
  ON public.site_availability_blocks IS
  'No overlapping blocks on the same site (D4). Half-open daterange [starts_on, ends_on). '
  'Adjacent ranges OK. DEFERRABLE so bulk updates can shift adjacent blocks (#90). '
  'Map 23P01 → DB_AVAILABILITY_BLOCK_OVERLAP in the app.';

-- ---------------------------------------------------------------------------
-- Audit log
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.park_ops_bulk_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  applied_by uuid NOT NULL REFERENCES public.profiles (id) ON DELETE RESTRICT,
  campground_id uuid NOT NULL REFERENCES public.campgrounds (id) ON DELETE CASCADE,
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  action_type text NOT NULL,
  summary text NOT NULL,
  payload jsonb NOT NULL,
  CONSTRAINT park_ops_bulk_audit_action_type_chk
    CHECK (action_type IN ('bulk_pricing_rules', 'bulk_availability_blocks')),
  CONSTRAINT park_ops_bulk_audit_summary_chk
    CHECK (
      summary = btrim(summary)
      AND char_length(summary) BETWEEN 1 AND 500
      AND summary !~ '[[:cntrl:]]'::text
    ),
  CONSTRAINT park_ops_bulk_audit_payload_object_chk
    CHECK (jsonb_typeof(payload) = 'object')
);

CREATE INDEX IF NOT EXISTS park_ops_bulk_audit_park_applied_idx
  ON public.park_ops_bulk_audit (campground_id, applied_at DESC, id DESC);

COMMENT ON TABLE public.park_ops_bulk_audit IS
  'Applied park-ops bulk pricing and availability changes (#90 slice 1). '
  'Inserted only by apply_bulk_* RPCs. RLS: can_manage_campground SELECT; '
  'no client writes.';

COMMENT ON COLUMN public.park_ops_bulk_audit.applied_by IS
  'Live profile that applied the bulk change (auth.uid()). '
  'FK ON DELETE RESTRICT matches bookings.user_id (#80): accounts are '
  'anonymized, not hard-deleted, so the audit row keeps who applied it.';

COMMENT ON COLUMN public.park_ops_bulk_audit.action_type IS
  'bulk_pricing_rules or bulk_availability_blocks.';

COMMENT ON COLUMN public.park_ops_bulk_audit.payload IS
  'Request rows plus the preview diff that was applied.';

ALTER TABLE public.park_ops_bulk_audit ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS park_ops_bulk_audit_select_park_ops
  ON public.park_ops_bulk_audit;
CREATE POLICY park_ops_bulk_audit_select_park_ops
  ON public.park_ops_bulk_audit
  FOR SELECT TO authenticated
  USING (
    (SELECT public._campy_caller_is_live())
    AND (SELECT public.can_manage_campground(campground_id))
  );

REVOKE ALL ON TABLE public.park_ops_bulk_audit FROM PUBLIC;
REVOKE ALL ON TABLE public.park_ops_bulk_audit FROM anon;
REVOKE ALL ON TABLE public.park_ops_bulk_audit FROM authenticated;
GRANT SELECT ON TABLE public.park_ops_bulk_audit TO authenticated;

-- ---------------------------------------------------------------------------
-- Internal helpers (no client EXECUTE)
-- ---------------------------------------------------------------------------
-- Match lib/site-pricing-rules.ts PRICING_RULES_MAX_DEPTH: root container is
-- depth 0, and a container deeper than 32 is rejected before recursion.
CREATE OR REPLACE FUNCTION public._campy_pricing_rules_issue(
  p_value jsonb,
  p_depth integer DEFAULT 0
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_key text;
  v_child jsonb;
  v_issue text;
BEGIN
  IF p_value IS NULL THEN
    RETURN NULL;
  END IF;

  IF jsonb_typeof(p_value) IN ('object', 'array') AND p_depth > 32 THEN
    RETURN 'pricing_rules_too_deep';
  END IF;

  IF jsonb_typeof(p_value) = 'object' THEN
    FOR v_key, v_child IN
      SELECT e.key, e.value FROM jsonb_each(p_value) AS e
    LOOP
      IF v_key IN ('__proto__', 'constructor', 'prototype') THEN
        RETURN 'pricing_rules_forbidden_key';
      END IF;
      v_issue := public._campy_pricing_rules_issue(v_child, p_depth + 1);
      IF v_issue IS NOT NULL THEN
        RETURN v_issue;
      END IF;
    END LOOP;
  ELSIF jsonb_typeof(p_value) = 'array' THEN
    FOR v_child IN
      SELECT e.value FROM jsonb_array_elements(p_value) AS e
    LOOP
      v_issue := public._campy_pricing_rules_issue(v_child, p_depth + 1);
      IF v_issue IS NOT NULL THEN
        RETURN v_issue;
      END IF;
    END LOOP;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public._campy_pricing_rules_issue(jsonb, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_pricing_rules_issue(jsonb, integer) FROM anon;
REVOKE ALL ON FUNCTION public._campy_pricing_rules_issue(jsonb, integer) FROM authenticated;

COMMENT ON FUNCTION public._campy_pricing_rules_issue(jsonb, integer) IS
  'Return pricing_rules_too_deep or pricing_rules_forbidden_key for a jsonb '
  'tree, else NULL. Depth cap 32 matches lib/site-pricing-rules.ts (#90).';

CREATE OR REPLACE FUNCTION public._campy_require_managed_campground(
  p_campground_id uuid
)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (SELECT auth.uid()) IS NULL
     OR NOT public._campy_caller_is_live()
     OR p_campground_id IS NULL
     OR NOT public.can_manage_campground(p_campground_id) THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.campgrounds AS c WHERE c.id = p_campground_id
  ) THEN
    RAISE EXCEPTION 'campground not found'
      USING ERRCODE = 'P0002';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public._campy_require_managed_campground(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_require_managed_campground(uuid) FROM anon;
REVOKE ALL ON FUNCTION public._campy_require_managed_campground(uuid) FROM authenticated;

COMMENT ON FUNCTION public._campy_require_managed_campground(uuid) IS
  'Raise 42501 unless the live caller can_manage_campground; P0002 if missing (#90).';

CREATE OR REPLACE FUNCTION public._campy_bulk_invalid(
  p_index integer,
  p_reason text,
  p_site_id uuid DEFAULT NULL,
  p_block_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT jsonb_strip_nulls(
    jsonb_build_object(
      'index', p_index,
      'reason', p_reason,
      'site_id', p_site_id,
      'block_id', p_block_id
    )
  );
$$;

REVOKE ALL ON FUNCTION public._campy_bulk_invalid(integer, text, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_bulk_invalid(integer, text, uuid, uuid) FROM anon;
REVOKE ALL ON FUNCTION public._campy_bulk_invalid(integer, text, uuid, uuid) FROM authenticated;

-- ---------------------------------------------------------------------------
-- Pricing preview (shared by preview + apply)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._campy_preview_bulk_site_pricing(
  p_campground_id uuid,
  p_rows jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_invalid jsonb := '[]'::jsonb;
  v_changes jsonb := '[]'::jsonb;
  v_row jsonb;
  v_index integer := 0;
  v_site_id uuid;
  v_site_name text;
  v_old_price numeric(8,2);
  v_old_rules jsonb;
  v_new_price numeric(8,2);
  v_new_rules jsonb;
  v_has_price boolean;
  v_has_rules boolean;
  v_price numeric;
  v_seen uuid[] := ARRAY[]::uuid[];
  v_count integer;
BEGIN
  PERFORM public._campy_require_managed_campground(p_campground_id);

  IF p_rows IS NULL OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'campground_id', p_campground_id,
      'action_type', 'bulk_pricing_rules',
      'changes', '[]'::jsonb,
      'invalid', jsonb_build_array(
        public._campy_bulk_invalid(NULL, 'rows_must_be_array')
      ),
      'conflicts', '[]'::jsonb
    );
  END IF;

  v_count := jsonb_array_length(p_rows);
  IF v_count < 1 OR v_count > 200 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'campground_id', p_campground_id,
      'action_type', 'bulk_pricing_rules',
      'changes', '[]'::jsonb,
      'invalid', jsonb_build_array(
        public._campy_bulk_invalid(NULL, 'row_count')
      ),
      'conflicts', '[]'::jsonb
    );
  END IF;

  FOR v_row IN SELECT e.value FROM jsonb_array_elements(p_rows) AS e
  LOOP
    v_has_price := false;
    v_has_rules := false;
    v_new_price := NULL;
    v_new_rules := NULL;
    v_site_id := NULL;
    v_site_name := NULL;

    IF jsonb_typeof(v_row) IS DISTINCT FROM 'object' THEN
      v_invalid := v_invalid || jsonb_build_array(
        public._campy_bulk_invalid(v_index, 'row_must_be_object')
      );
      v_index := v_index + 1;
      CONTINUE;
    END IF;

    BEGIN
      v_site_id := (v_row->>'site_id')::uuid;
    EXCEPTION
      WHEN invalid_text_representation THEN
        v_site_id := NULL;
    END;

    IF v_site_id IS NULL THEN
      v_invalid := v_invalid || jsonb_build_array(
        public._campy_bulk_invalid(v_index, 'invalid_site_id')
      );
      v_index := v_index + 1;
      CONTINUE;
    END IF;

    IF v_site_id = ANY (v_seen) THEN
      v_invalid := v_invalid || jsonb_build_array(
        public._campy_bulk_invalid(v_index, 'duplicate_site_id', v_site_id)
      );
      v_index := v_index + 1;
      CONTINUE;
    END IF;
    v_seen := v_seen || v_site_id;

    SELECT s.name, s.price_per_night_base, s.pricing_rules
      INTO v_site_name, v_old_price, v_old_rules
    FROM public.sites AS s
    WHERE s.id = v_site_id
      AND s.campground_id = p_campground_id;

    IF NOT FOUND THEN
      IF EXISTS (SELECT 1 FROM public.sites AS s WHERE s.id = v_site_id) THEN
        v_invalid := v_invalid || jsonb_build_array(
          public._campy_bulk_invalid(v_index, 'cross_campground', v_site_id)
        );
      ELSE
        v_invalid := v_invalid || jsonb_build_array(
          public._campy_bulk_invalid(v_index, 'site_not_found', v_site_id)
        );
      END IF;
      v_index := v_index + 1;
      CONTINUE;
    END IF;

    v_has_price := v_row ? 'price_per_night_base';
    v_has_rules := v_row ? 'pricing_rules';

    IF NOT v_has_price AND NOT v_has_rules THEN
      v_invalid := v_invalid || jsonb_build_array(
        public._campy_bulk_invalid(v_index, 'missing_pricing_fields', v_site_id)
      );
      v_index := v_index + 1;
      CONTINUE;
    END IF;

    IF v_has_price THEN
      IF jsonb_typeof(v_row->'price_per_night_base') IS DISTINCT FROM 'number' THEN
        v_invalid := v_invalid || jsonb_build_array(
          public._campy_bulk_invalid(v_index, 'invalid_price', v_site_id)
        );
        v_index := v_index + 1;
        CONTINUE;
      END IF;
      v_price := (v_row->>'price_per_night_base')::numeric;
      IF v_price IS NULL
         OR v_price <= 0
         OR v_price > 100000
         OR v_price <> round(v_price, 2) THEN
        v_invalid := v_invalid || jsonb_build_array(
          public._campy_bulk_invalid(v_index, 'invalid_price', v_site_id)
        );
        v_index := v_index + 1;
        CONTINUE;
      END IF;
      v_new_price := v_price::numeric(8,2);
    ELSE
      v_new_price := v_old_price;
    END IF;

    IF v_has_rules THEN
      IF jsonb_typeof(v_row->'pricing_rules') IS DISTINCT FROM 'object' THEN
        v_invalid := v_invalid || jsonb_build_array(
          public._campy_bulk_invalid(v_index, 'pricing_rules_not_object', v_site_id)
        );
        v_index := v_index + 1;
        CONTINUE;
      END IF;
      IF char_length((v_row->'pricing_rules')::text) > 8192 THEN
        v_invalid := v_invalid || jsonb_build_array(
          public._campy_bulk_invalid(v_index, 'pricing_rules_too_large', v_site_id)
        );
        v_index := v_index + 1;
        CONTINUE;
      END IF;
      IF public._campy_pricing_rules_issue(v_row->'pricing_rules') IS NOT NULL THEN
        v_invalid := v_invalid || jsonb_build_array(
          public._campy_bulk_invalid(
            v_index,
            public._campy_pricing_rules_issue(v_row->'pricing_rules'),
            v_site_id
          )
        );
        v_index := v_index + 1;
        CONTINUE;
      END IF;
      v_new_rules := v_row->'pricing_rules';
    ELSE
      v_new_rules := v_old_rules;
    END IF;

    v_changes := v_changes || jsonb_build_array(
      jsonb_build_object(
        'site_id', v_site_id,
        'site_name', v_site_name,
        'old_price_per_night_base', v_old_price,
        'new_price_per_night_base', v_new_price,
        'old_pricing_rules', v_old_rules,
        'new_pricing_rules', v_new_rules
      )
    );
    v_index := v_index + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', jsonb_array_length(v_invalid) = 0,
    'campground_id', p_campground_id,
    'action_type', 'bulk_pricing_rules',
    'changes', v_changes,
    'invalid', v_invalid,
    'conflicts', '[]'::jsonb
  );
END;
$$;

REVOKE ALL ON FUNCTION public._campy_preview_bulk_site_pricing(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_preview_bulk_site_pricing(uuid, jsonb) FROM anon;
REVOKE ALL ON FUNCTION public._campy_preview_bulk_site_pricing(uuid, jsonb) FROM authenticated;

-- ---------------------------------------------------------------------------
-- Availability preview (shared by preview + apply)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._campy_preview_bulk_availability(
  p_campground_id uuid,
  p_ops jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_invalid jsonb := '[]'::jsonb;
  v_changes jsonb := '[]'::jsonb;
  v_conflicts jsonb := '[]'::jsonb;
  v_row jsonb;
  v_index integer := 0;
  v_op text;
  v_site_id uuid;
  v_block_id uuid;
  v_site_name text;
  v_starts date;
  v_ends date;
  v_note text;
  v_old_starts date;
  v_old_ends date;
  v_old_note text;
  v_pending integer;
  v_confirmed integer;
  v_count integer;
  v_seen_blocks uuid[] := ARRAY[]::uuid[];
  rec record;
  v_batch_starts date[] := ARRAY[]::date[];
  v_batch_ends date[] := ARRAY[]::date[];
  v_batch_sites uuid[] := ARRAY[]::uuid[];
  v_batch_blocks uuid[] := ARRAY[]::uuid[];
  v_batch_ops text[] := ARRAY[]::text[];
  v_batch_indices integer[] := ARRAY[]::integer[];
  v_i integer;
  v_j integer;
  v_replaced_blocks uuid[] := ARRAY[]::uuid[];
  v_change jsonb;
BEGIN
  PERFORM public._campy_require_managed_campground(p_campground_id);

  SELECT public._campy_booking_status_id('pending') INTO v_pending;
  SELECT public._campy_booking_status_id('confirmed') INTO v_confirmed;

  IF p_ops IS NULL OR jsonb_typeof(p_ops) IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'campground_id', p_campground_id,
      'action_type', 'bulk_availability_blocks',
      'changes', '[]'::jsonb,
      'invalid', jsonb_build_array(
        public._campy_bulk_invalid(NULL, 'ops_must_be_array')
      ),
      'conflicts', '[]'::jsonb
    );
  END IF;

  v_count := jsonb_array_length(p_ops);
  IF v_count < 1 OR v_count > 200 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'campground_id', p_campground_id,
      'action_type', 'bulk_availability_blocks',
      'changes', '[]'::jsonb,
      'invalid', jsonb_build_array(
        public._campy_bulk_invalid(NULL, 'row_count')
      ),
      'conflicts', '[]'::jsonb
    );
  END IF;

  FOR v_row IN SELECT e.value FROM jsonb_array_elements(p_ops) AS e
  LOOP
    v_op := NULL;
    v_site_id := NULL;
    v_block_id := NULL;
    v_site_name := NULL;
    v_starts := NULL;
    v_ends := NULL;
    v_note := NULL;
    v_old_starts := NULL;
    v_old_ends := NULL;
    v_old_note := NULL;

    IF jsonb_typeof(v_row) IS DISTINCT FROM 'object' THEN
      v_invalid := v_invalid || jsonb_build_array(
        public._campy_bulk_invalid(v_index, 'row_must_be_object')
      );
      v_index := v_index + 1;
      CONTINUE;
    END IF;

    v_op := v_row->>'op';
    IF v_op IS NULL OR v_op NOT IN ('create', 'update', 'delete') THEN
      v_invalid := v_invalid || jsonb_build_array(
        public._campy_bulk_invalid(v_index, 'invalid_op')
      );
      v_index := v_index + 1;
      CONTINUE;
    END IF;

    IF v_op IN ('update', 'delete') THEN
      BEGIN
        v_block_id := (v_row->>'block_id')::uuid;
      EXCEPTION
        WHEN invalid_text_representation THEN
          v_block_id := NULL;
      END;
      IF v_block_id IS NULL THEN
        v_invalid := v_invalid || jsonb_build_array(
          public._campy_bulk_invalid(v_index, 'invalid_block_id')
        );
        v_index := v_index + 1;
        CONTINUE;
      END IF;
      IF v_block_id = ANY (v_seen_blocks) THEN
        v_invalid := v_invalid || jsonb_build_array(
          public._campy_bulk_invalid(v_index, 'duplicate_block_id', NULL, v_block_id)
        );
        v_index := v_index + 1;
        CONTINUE;
      END IF;
      v_seen_blocks := v_seen_blocks || v_block_id;

      SELECT b.site_id, s.name, b.starts_on, b.ends_on, b.note
        INTO v_site_id, v_site_name, v_old_starts, v_old_ends, v_old_note
      FROM public.site_availability_blocks AS b
      INNER JOIN public.sites AS s ON s.id = b.site_id
      WHERE b.id = v_block_id
        AND s.campground_id = p_campground_id;

      IF NOT FOUND THEN
        IF EXISTS (
          SELECT 1 FROM public.site_availability_blocks AS b WHERE b.id = v_block_id
        ) THEN
          v_invalid := v_invalid || jsonb_build_array(
            public._campy_bulk_invalid(v_index, 'cross_campground', NULL, v_block_id)
          );
        ELSE
          v_invalid := v_invalid || jsonb_build_array(
            public._campy_bulk_invalid(v_index, 'block_not_found', NULL, v_block_id)
          );
        END IF;
        v_index := v_index + 1;
        CONTINUE;
      END IF;
    END IF;

    IF v_op = 'create' THEN
      BEGIN
        v_site_id := (v_row->>'site_id')::uuid;
      EXCEPTION
        WHEN invalid_text_representation THEN
          v_site_id := NULL;
      END;
      IF v_site_id IS NULL THEN
        v_invalid := v_invalid || jsonb_build_array(
          public._campy_bulk_invalid(v_index, 'invalid_site_id')
        );
        v_index := v_index + 1;
        CONTINUE;
      END IF;

      SELECT s.name INTO v_site_name
      FROM public.sites AS s
      WHERE s.id = v_site_id
        AND s.campground_id = p_campground_id;

      IF NOT FOUND THEN
        IF EXISTS (SELECT 1 FROM public.sites AS s WHERE s.id = v_site_id) THEN
          v_invalid := v_invalid || jsonb_build_array(
            public._campy_bulk_invalid(v_index, 'cross_campground', v_site_id)
          );
        ELSE
          v_invalid := v_invalid || jsonb_build_array(
            public._campy_bulk_invalid(v_index, 'site_not_found', v_site_id)
          );
        END IF;
        v_index := v_index + 1;
        CONTINUE;
      END IF;
    END IF;

    IF v_op IN ('create', 'update') THEN
      BEGIN
        IF (v_row->>'starts_on') IS NULL
           OR (v_row->>'starts_on') !~ '^\d{4}-\d{2}-\d{2}$' THEN
          RAISE EXCEPTION 'bad start';
        END IF;
        v_starts := (v_row->>'starts_on')::date;
      EXCEPTION
        WHEN OTHERS THEN
          v_invalid := v_invalid || jsonb_build_array(
            public._campy_bulk_invalid(v_index, 'invalid_start', v_site_id, v_block_id)
          );
          v_index := v_index + 1;
          CONTINUE;
      END;

      BEGIN
        IF (v_row->>'ends_on') IS NULL
           OR (v_row->>'ends_on') !~ '^\d{4}-\d{2}-\d{2}$' THEN
          RAISE EXCEPTION 'bad end';
        END IF;
        v_ends := (v_row->>'ends_on')::date;
      EXCEPTION
        WHEN OTHERS THEN
          v_invalid := v_invalid || jsonb_build_array(
            public._campy_bulk_invalid(v_index, 'invalid_end', v_site_id, v_block_id)
          );
          v_index := v_index + 1;
          CONTINUE;
      END;

      IF v_ends <= v_starts THEN
        v_invalid := v_invalid || jsonb_build_array(
          public._campy_bulk_invalid(v_index, 'range', v_site_id, v_block_id)
        );
        v_index := v_index + 1;
        CONTINUE;
      END IF;

      IF (v_ends - v_starts) > 1096 THEN
        v_invalid := v_invalid || jsonb_build_array(
          public._campy_bulk_invalid(v_index, 'too_long', v_site_id, v_block_id)
        );
        v_index := v_index + 1;
        CONTINUE;
      END IF;

      IF v_row ? 'note' THEN
        IF jsonb_typeof(v_row->'note') = 'null' THEN
          v_note := NULL;
        ELSIF jsonb_typeof(v_row->'note') IS DISTINCT FROM 'string' THEN
          v_invalid := v_invalid || jsonb_build_array(
            public._campy_bulk_invalid(v_index, 'invalid_note', v_site_id, v_block_id)
          );
          v_index := v_index + 1;
          CONTINUE;
        ELSE
          v_note := btrim(v_row->>'note');
          IF v_note = '' THEN
            v_note := NULL;
          ELSIF char_length(v_note) > 500 OR v_note ~ '[[:cntrl:]]'::text THEN
            v_invalid := v_invalid || jsonb_build_array(
              public._campy_bulk_invalid(v_index, 'invalid_note', v_site_id, v_block_id)
            );
            v_index := v_index + 1;
            CONTINUE;
          END IF;
        END IF;
      ELSIF v_op = 'update' THEN
        v_note := v_old_note;
      END IF;
    END IF;

    -- Only fully validated update/delete rows hide their current range.
    IF v_op IN ('update', 'delete') THEN
      v_replaced_blocks := v_replaced_blocks || v_block_id;
    END IF;

    v_batch_ops := v_batch_ops || v_op;
    v_batch_sites := v_batch_sites || v_site_id;
    v_batch_blocks := v_batch_blocks || v_block_id;
    v_batch_starts := v_batch_starts || v_starts;
    v_batch_ends := v_batch_ends || v_ends;
    v_batch_indices := v_batch_indices || v_index;

    v_changes := v_changes || jsonb_build_array(
      jsonb_strip_nulls(
        jsonb_build_object(
          'index', v_index,
          'op', v_op,
          'site_id', v_site_id,
          'site_name', v_site_name,
          'block_id', v_block_id,
          'old_starts_on', v_old_starts,
          'old_ends_on', v_old_ends,
          'old_note', v_old_note,
          'new_starts_on', CASE WHEN v_op = 'delete' THEN NULL ELSE v_starts END,
          'new_ends_on', CASE WHEN v_op = 'delete' THEN NULL ELSE v_ends END,
          'new_note', CASE WHEN v_op = 'delete' THEN NULL ELSE v_note END
        )
      )
    );

    v_index := v_index + 1;
  END LOOP;

  -- Overlap checks run after validation so only successful update/delete
  -- rows are excluded from the existing-block scan.
  FOR v_change IN
    SELECT e.value FROM jsonb_array_elements(v_changes) AS e
  LOOP
    IF v_change->>'op' NOT IN ('create', 'update') THEN
      CONTINUE;
    END IF;
    v_site_id := (v_change->>'site_id')::uuid;
    v_site_name := v_change->>'site_name';
    v_starts := (v_change->>'new_starts_on')::date;
    v_ends := (v_change->>'new_ends_on')::date;
    v_index := (v_change->>'index')::integer;

    IF EXISTS (
      SELECT 1
      FROM public.site_availability_blocks AS b
      WHERE b.site_id = v_site_id
        AND NOT (b.id = ANY (v_replaced_blocks))
        AND daterange(b.starts_on, b.ends_on, '[)')
            && daterange(v_starts, v_ends, '[)')
    ) THEN
      v_conflicts := v_conflicts || jsonb_build_array(
        jsonb_build_object(
          'kind', 'block',
          'index', v_index,
          'site_id', v_site_id,
          'site_name', v_site_name,
          'starts_on', v_starts,
          'ends_on', v_ends
        )
      );
    END IF;

    FOR rec IN
      SELECT b.id, bs.name AS status_name, b.check_in, b.check_out
      FROM public.bookings AS b
      INNER JOIN public.booking_statuses AS bs ON bs.id = b.status_id
      WHERE b.site_id = v_site_id
        AND b.status_id IN (v_pending, v_confirmed)
        AND daterange(b.check_in, b.check_out, '[)')
            && daterange(v_starts, v_ends, '[)')
    LOOP
      v_conflicts := v_conflicts || jsonb_build_array(
        jsonb_build_object(
          'kind', 'booking',
          'index', v_index,
          'site_id', v_site_id,
          'site_name', v_site_name,
          'starts_on', v_starts,
          'ends_on', v_ends,
          'booking_id', rec.id,
          'status', rec.status_name,
          'check_in', rec.check_in,
          'check_out', rec.check_out
        )
      );
    END LOOP;
  END LOOP;

  -- Intra-batch overlap among create/update ranges on the same site.
  -- Report the original p_ops indexes, not positions in the filtered arrays.
  IF v_batch_ops IS NOT NULL THEN
    FOR v_i IN 1..coalesce(array_length(v_batch_ops, 1), 0)
    LOOP
      IF v_batch_ops[v_i] NOT IN ('create', 'update') THEN
        CONTINUE;
      END IF;
      FOR v_j IN (v_i + 1)..coalesce(array_length(v_batch_ops, 1), 0)
      LOOP
        IF v_batch_ops[v_j] NOT IN ('create', 'update') THEN
          CONTINUE;
        END IF;
        IF v_batch_sites[v_i] = v_batch_sites[v_j]
           AND daterange(v_batch_starts[v_i], v_batch_ends[v_i], '[)')
               && daterange(v_batch_starts[v_j], v_batch_ends[v_j], '[)') THEN
          v_conflicts := v_conflicts || jsonb_build_array(
            jsonb_build_object(
              'kind', 'batch_overlap',
              'index', v_batch_indices[v_j],
              'other_index', v_batch_indices[v_i],
              'site_id', v_batch_sites[v_i],
              'starts_on', v_batch_starts[v_j],
              'ends_on', v_batch_ends[v_j]
            )
          );
        END IF;
      END LOOP;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'ok', jsonb_array_length(v_invalid) = 0 AND jsonb_array_length(v_conflicts) = 0,
    'campground_id', p_campground_id,
    'action_type', 'bulk_availability_blocks',
    'changes', v_changes,
    'invalid', v_invalid,
    'conflicts', v_conflicts
  );
END;
$$;

REVOKE ALL ON FUNCTION public._campy_preview_bulk_availability(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_preview_bulk_availability(uuid, jsonb) FROM anon;
REVOKE ALL ON FUNCTION public._campy_preview_bulk_availability(uuid, jsonb) FROM authenticated;

-- ---------------------------------------------------------------------------
-- Public preview RPCs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.preview_bulk_site_pricing_rules(
  p_campground_id uuid,
  p_rows jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN public._campy_preview_bulk_site_pricing(p_campground_id, p_rows);
END;
$$;

REVOKE ALL ON FUNCTION public.preview_bulk_site_pricing_rules(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.preview_bulk_site_pricing_rules(uuid, jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.preview_bulk_site_pricing_rules(uuid, jsonb)
  TO authenticated;

COMMENT ON FUNCTION public.preview_bulk_site_pricing_rules(uuid, jsonb) IS
  'Preview a single-campground bulk pricing-rule update (#90 slice 1). '
  'Requires can_manage_campground. Writes nothing. Rejects cross-campground sites.';

CREATE OR REPLACE FUNCTION public.preview_bulk_site_availability_blocks(
  p_campground_id uuid,
  p_ops jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN public._campy_preview_bulk_availability(p_campground_id, p_ops);
END;
$$;

REVOKE ALL ON FUNCTION public.preview_bulk_site_availability_blocks(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.preview_bulk_site_availability_blocks(uuid, jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.preview_bulk_site_availability_blocks(uuid, jsonb)
  TO authenticated;

COMMENT ON FUNCTION public.preview_bulk_site_availability_blocks(uuid, jsonb) IS
  'Preview a single-campground bulk availability-block change (#90 slice 1). '
  'Requires can_manage_campground. Returns structured booking/block conflicts. '
  'Writes nothing. Rejects cross-campground sites/blocks.';

-- ---------------------------------------------------------------------------
-- Public apply RPCs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_bulk_site_pricing_rules(
  p_campground_id uuid,
  p_rows jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_preview jsonb;
  v_change jsonb;
  v_site_id uuid;
  v_audit_id uuid;
  v_uid uuid := (SELECT auth.uid());
BEGIN
  PERFORM public._campy_require_managed_campground(p_campground_id);

  -- Reject a bad payload before scanning rows or locking sites.
  IF p_rows IS NULL
     OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_rows) < 1
     OR jsonb_array_length(p_rows) > 200 THEN
    RETURN public._campy_preview_bulk_site_pricing(p_campground_id, p_rows);
  END IF;

  -- Lock target sites in id order so concurrent applies cannot interleave.
  PERFORM 1
  FROM public.sites AS s
  WHERE s.campground_id = p_campground_id
    AND s.id IN (
      SELECT DISTINCT (e.value->>'site_id')::uuid
      FROM jsonb_array_elements(
        CASE
          WHEN p_rows IS NOT NULL AND jsonb_typeof(p_rows) = 'array' THEN p_rows
          ELSE '[]'::jsonb
        END
      ) AS e
      WHERE (e.value->>'site_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    )
  ORDER BY s.id
  FOR UPDATE;

  v_preview := public._campy_preview_bulk_site_pricing(p_campground_id, p_rows);
  IF coalesce((v_preview->>'ok')::boolean, false) IS NOT TRUE THEN
    RETURN v_preview;
  END IF;

  FOR v_change IN
    SELECT e.value FROM jsonb_array_elements(v_preview->'changes') AS e
  LOOP
    v_site_id := (v_change->>'site_id')::uuid;
    UPDATE public.sites AS s
    SET
      price_per_night_base = (v_change->>'new_price_per_night_base')::numeric,
      pricing_rules = v_change->'new_pricing_rules',
      updated_at = clock_timestamp()
    WHERE s.id = v_site_id
      AND s.campground_id = p_campground_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'bulk pricing site disappeared'
        USING ERRCODE = '40001';
    END IF;
  END LOOP;

  INSERT INTO public.park_ops_bulk_audit (
    applied_by, campground_id, action_type, summary, payload
  ) VALUES (
    v_uid,
    p_campground_id,
    'bulk_pricing_rules',
    format(
      'Updated pricing on %s site(s)',
      jsonb_array_length(v_preview->'changes')
    ),
    jsonb_build_object(
      'rows', p_rows,
      'changes', v_preview->'changes'
    )
  )
  RETURNING id INTO v_audit_id;

  RETURN v_preview || jsonb_build_object('applied', true, 'audit_id', v_audit_id);
END;
$$;

REVOKE ALL ON FUNCTION public.apply_bulk_site_pricing_rules(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.apply_bulk_site_pricing_rules(uuid, jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.apply_bulk_site_pricing_rules(uuid, jsonb)
  TO authenticated;

COMMENT ON FUNCTION public.apply_bulk_site_pricing_rules(uuid, jsonb) IS
  'Atomically apply a single-campground bulk pricing-rule update (#90 slice 1). '
  'Requires can_manage_campground. Invalid or cross-campground rows write nothing '
  'and return the preview payload. Successful applies write park_ops_bulk_audit.';

CREATE OR REPLACE FUNCTION public.apply_bulk_site_availability_blocks(
  p_campground_id uuid,
  p_ops jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_preview jsonb;
  v_change jsonb;
  v_site_id uuid;
  v_block_id uuid;
  v_op text;
  v_audit_id uuid;
  v_uid uuid := (SELECT auth.uid());
  v_note text;
  v_changes jsonb;
  v_i integer;
BEGIN
  PERFORM public._campy_require_managed_campground(p_campground_id);

  -- Reject a bad payload before scanning rows or taking availability locks.
  IF p_ops IS NULL
     OR jsonb_typeof(p_ops) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_ops) < 1
     OR jsonb_array_length(p_ops) > 200 THEN
    RETURN public._campy_preview_bulk_availability(p_campground_id, p_ops);
  END IF;

  -- Lock every site in the park that this batch can touch, in id order.
  FOR v_site_id IN
    SELECT DISTINCT s.id
    FROM public.sites AS s
    WHERE s.campground_id = p_campground_id
      AND (
        s.id IN (
          SELECT (e.value->>'site_id')::uuid
          FROM jsonb_array_elements(
            CASE
              WHEN p_ops IS NOT NULL AND jsonb_typeof(p_ops) = 'array' THEN p_ops
              ELSE '[]'::jsonb
            END
          ) AS e
          WHERE (e.value->>'site_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        )
        OR s.id IN (
          SELECT b.site_id
          FROM public.site_availability_blocks AS b
          WHERE b.id IN (
            SELECT (e.value->>'block_id')::uuid
            FROM jsonb_array_elements(
              CASE
                WHEN p_ops IS NOT NULL AND jsonb_typeof(p_ops) = 'array' THEN p_ops
                ELSE '[]'::jsonb
              END
            ) AS e
            WHERE (e.value->>'block_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          )
        )
      )
    ORDER BY s.id
  LOOP
    PERFORM public._campy_lock_site_availability(v_site_id);
  END LOOP;

  v_preview := public._campy_preview_bulk_availability(p_campground_id, p_ops);
  IF coalesce((v_preview->>'ok')::boolean, false) IS NOT TRUE THEN
    RETURN v_preview;
  END IF;

  -- Adjacent block updates can overlap an old range mid-batch. Check the
  -- exclusion constraint at commit so a valid final layout can apply.
  SET CONSTRAINTS public.site_availability_blocks_no_overlap DEFERRED;

  -- Deletes first so later creates/updates can reuse freed nights.
  FOR v_change IN
    SELECT e.value
    FROM jsonb_array_elements(v_preview->'changes') AS e
    WHERE e.value->>'op' = 'delete'
  LOOP
    v_block_id := (v_change->>'block_id')::uuid;
    DELETE FROM public.site_availability_blocks AS b
    WHERE b.id = v_block_id
      AND b.site_id IN (
        SELECT s.id FROM public.sites AS s WHERE s.campground_id = p_campground_id
      );
    IF NOT FOUND THEN
      RAISE EXCEPTION 'bulk availability block disappeared'
        USING ERRCODE = '40001';
    END IF;
  END LOOP;

  FOR v_change IN
    SELECT e.value
    FROM jsonb_array_elements(v_preview->'changes') AS e
    WHERE e.value->>'op' = 'update'
  LOOP
    v_block_id := (v_change->>'block_id')::uuid;
    v_note := v_change->>'new_note';
    UPDATE public.site_availability_blocks AS b
    SET
      starts_on = (v_change->>'new_starts_on')::date,
      ends_on = (v_change->>'new_ends_on')::date,
      note = v_note
    WHERE b.id = v_block_id
      AND b.site_id IN (
        SELECT s.id FROM public.sites AS s WHERE s.campground_id = p_campground_id
      );
    IF NOT FOUND THEN
      RAISE EXCEPTION 'bulk availability block disappeared'
        USING ERRCODE = '40001';
    END IF;
  END LOOP;

  v_changes := v_preview->'changes';
  FOR v_i IN 0..jsonb_array_length(v_changes) - 1
  LOOP
    v_change := v_changes->v_i;
    IF v_change->>'op' IS DISTINCT FROM 'create' THEN
      CONTINUE;
    END IF;
    v_site_id := (v_change->>'site_id')::uuid;
    v_note := v_change->>'new_note';
    INSERT INTO public.site_availability_blocks (
      site_id, starts_on, ends_on, note
    ) VALUES (
      v_site_id,
      (v_change->>'new_starts_on')::date,
      (v_change->>'new_ends_on')::date,
      v_note
    )
    RETURNING id INTO v_block_id;
    v_changes := jsonb_set(
      v_changes,
      ARRAY[v_i::text],
      v_change || jsonb_build_object('block_id', v_block_id)
    );
  END LOOP;
  v_preview := jsonb_set(v_preview, '{changes}', v_changes);

  INSERT INTO public.park_ops_bulk_audit (
    applied_by, campground_id, action_type, summary, payload
  ) VALUES (
    v_uid,
    p_campground_id,
    'bulk_availability_blocks',
    format(
      'Applied %s availability block change(s)',
      jsonb_array_length(v_preview->'changes')
    ),
    jsonb_build_object(
      'ops', p_ops,
      'changes', v_preview->'changes'
    )
  )
  RETURNING id INTO v_audit_id;

  RETURN v_preview || jsonb_build_object('applied', true, 'audit_id', v_audit_id);
END;
$$;

REVOKE ALL ON FUNCTION public.apply_bulk_site_availability_blocks(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.apply_bulk_site_availability_blocks(uuid, jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.apply_bulk_site_availability_blocks(uuid, jsonb)
  TO authenticated;

COMMENT ON FUNCTION public.apply_bulk_site_availability_blocks(uuid, jsonb) IS
  'Atomically apply a single-campground bulk availability-block change (#90 slice 1). '
  'Requires can_manage_campground. Refuses pending/confirmed booking overlaps and '
  'returns structured conflicts. Invalid rows write nothing. Successful applies '
  'write park_ops_bulk_audit.';

COMMIT;

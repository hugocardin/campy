-- D4: site availability blocks (owner / admin calendar).
-- Half-open [starts_on, ends_on) matches bookings [check_in, check_out) so D5
-- create-booking and D7 date search can reuse the same overlap predicate.
-- Idempotent.

BEGIN;

-- ---------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.site_availability_blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES public.sites (id) ON DELETE CASCADE,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  note text,
  created_by uuid REFERENCES public.profiles (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT site_availability_blocks_range_chk
    CHECK (ends_on > starts_on),
  CONSTRAINT site_availability_blocks_note_chk
    CHECK (
      note IS NULL
      OR (
        note = btrim(note)
        AND char_length(note) >= 1
        AND char_length(note) <= 500
        AND note !~ '[[:cntrl:]]'::text
      )
    )
);

COMMENT ON TABLE public.site_availability_blocks IS
  'Owner/admin blocked date ranges per site (D4). Half-open [starts_on, ends_on) '
  'nights unavailable for guest booking/search. Not bookings — no guest/price/status.';

COMMENT ON COLUMN public.site_availability_blocks.starts_on IS
  'First blocked night (inclusive). Same calendar date semantics as bookings.check_in.';

COMMENT ON COLUMN public.site_availability_blocks.ends_on IS
  'Exclusive end date (morning after last blocked night). Same as bookings.check_out.';

COMMENT ON COLUMN public.site_availability_blocks.note IS
  'Optional trimmed note (1–500 chars). NULL = no note.';

COMMENT ON COLUMN public.site_availability_blocks.created_by IS
  'Profile that created the block (auth.uid() at insert). SET NULL on profile delete.';

-- Overlap EXCLUDE (btree_gist already installed for bookings_no_overlap)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.site_availability_blocks'::regclass
      AND conname = 'site_availability_blocks_no_overlap'
  ) THEN
    ALTER TABLE public.site_availability_blocks
      ADD CONSTRAINT site_availability_blocks_no_overlap
      EXCLUDE USING gist (
        site_id WITH =,
        daterange(starts_on, ends_on, '[)') WITH &&
      );
  END IF;
END $$;

COMMENT ON CONSTRAINT site_availability_blocks_no_overlap
  ON public.site_availability_blocks IS
  'No overlapping blocks on the same site (D4). Half-open daterange [starts_on, ends_on). '
  'Adjacent ranges OK. Map 23P01 → DB_AVAILABILITY_BLOCK_OVERLAP in the app.';

CREATE INDEX IF NOT EXISTS site_availability_blocks_site_starts_idx
  ON public.site_availability_blocks (site_id, starts_on);

COMMENT ON INDEX public.site_availability_blocks_site_starts_idx IS
  'List/filter blocks by site chronologically (D4 admin UI + D7 search).';

-- ---------------------------------------------------------------------------
-- updated_at + created_by defaults
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.site_availability_blocks_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.created_by IS NULL THEN
      NEW.created_by := (SELECT auth.uid());
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  -- UPDATE: preserve created_by; refresh updated_at
  NEW.created_by := OLD.created_by;
  NEW.created_at := OLD.created_at;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.site_availability_blocks_before_write() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.site_availability_blocks_before_write() FROM anon;
REVOKE ALL ON FUNCTION public.site_availability_blocks_before_write() FROM authenticated;

COMMENT ON FUNCTION public.site_availability_blocks_before_write() IS
  'BEFORE INSERT/UPDATE on site_availability_blocks: stamp created_by / updated_at (D4).';

DROP TRIGGER IF EXISTS trg_site_availability_blocks_before_write
  ON public.site_availability_blocks;
CREATE TRIGGER trg_site_availability_blocks_before_write
  BEFORE INSERT OR UPDATE ON public.site_availability_blocks
  FOR EACH ROW
  EXECUTE FUNCTION public.site_availability_blocks_before_write();

-- ---------------------------------------------------------------------------
-- Helper for D5 create-booking / D7 search (overlap with a stay)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.site_dates_blocked(
  p_site_id uuid,
  p_check_in date,
  p_check_out date
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    p_site_id IS NOT NULL
    AND p_check_in IS NOT NULL
    AND p_check_out IS NOT NULL
    AND p_check_out > p_check_in
    AND EXISTS (
      SELECT 1
      FROM public.site_availability_blocks AS b
      WHERE b.site_id = p_site_id
        AND daterange(b.starts_on, b.ends_on, '[)')
            && daterange(p_check_in, p_check_out, '[)')
    );
$$;

REVOKE ALL ON FUNCTION public.site_dates_blocked(uuid, date, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.site_dates_blocked(uuid, date, date) FROM anon;
-- authenticated may call for UI probes; D5 RPC should also call as DEFINER.
GRANT EXECUTE ON FUNCTION public.site_dates_blocked(uuid, date, date)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.site_dates_blocked(uuid, date, date) IS
  'True when any site_availability_blocks row overlaps [p_check_in, p_check_out) (D4). '
  'D5 create-booking should refuse when true (same guest copy as booking overlap). '
  'D7 date search: filter sites where this is false (and no live booking overlap). '
  'Invalid/NULL args → false (caller validates stay length).';

-- ---------------------------------------------------------------------------
-- RLS + grants
-- ---------------------------------------------------------------------------
ALTER TABLE public.site_availability_blocks ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'site_availability_blocks'
  LOOP
    EXECUTE format(
      'DROP POLICY IF EXISTS %I ON public.site_availability_blocks',
      pol.policyname
    );
  END LOOP;
END $$;

-- Platform admin: full CRUD
CREATE POLICY site_availability_blocks_select_platform_admin
  ON public.site_availability_blocks
  FOR SELECT TO authenticated
  USING ((SELECT public.is_platform_admin()));

CREATE POLICY site_availability_blocks_insert_platform_admin
  ON public.site_availability_blocks
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_platform_admin()));

CREATE POLICY site_availability_blocks_update_platform_admin
  ON public.site_availability_blocks
  FOR UPDATE TO authenticated
  USING ((SELECT public.is_platform_admin()))
  WITH CHECK ((SELECT public.is_platform_admin()));

CREATE POLICY site_availability_blocks_delete_platform_admin
  ON public.site_availability_blocks
  FOR DELETE TO authenticated
  USING ((SELECT public.is_platform_admin()));

-- Park owner: CRUD on owned sites (Phase E calendar; D4 write path is admin UI)
CREATE POLICY site_availability_blocks_select_park_owner
  ON public.site_availability_blocks
  FOR SELECT TO authenticated
  USING (site_id IN (SELECT public.my_owned_site_ids()));

CREATE POLICY site_availability_blocks_insert_park_owner
  ON public.site_availability_blocks
  FOR INSERT TO authenticated
  WITH CHECK (site_id IN (SELECT public.my_owned_site_ids()));

CREATE POLICY site_availability_blocks_update_park_owner
  ON public.site_availability_blocks
  FOR UPDATE TO authenticated
  USING (site_id IN (SELECT public.my_owned_site_ids()))
  WITH CHECK (site_id IN (SELECT public.my_owned_site_ids()));

CREATE POLICY site_availability_blocks_delete_park_owner
  ON public.site_availability_blocks
  FOR DELETE TO authenticated
  USING (site_id IN (SELECT public.my_owned_site_ids()));

REVOKE ALL ON TABLE public.site_availability_blocks FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.site_availability_blocks
  TO authenticated;

COMMIT;

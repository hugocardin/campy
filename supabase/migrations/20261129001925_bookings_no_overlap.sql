-- #80: prevent double-booking on the same site for active statuses.
-- pending/confirmed occupy [check_in, check_out); cancelled/refunded do not.
-- Create RPC (Phase D write) must map exclusion_violation (23P01) to a
-- friendly "dates no longer available" error.
--
-- WARNING: DROP + ADD rebuilds the GiST index under an ACCESS EXCLUSIVE lock
-- on public.bookings. Fine at current size; do not treat re-runs as free.
-- Pre-check lists all overlapping pending/confirmed pairs before ALTER
-- (clearer than a raw 23P01 naming one pair). Follow-up #82 also re-runs this
-- pattern for DBs that already applied the constraint without the pre-check.
-- Idempotent.

BEGIN;

CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;

DO $mig$
DECLARE
  v_pending integer;
  v_confirmed integer;
  v_conflicts text;
BEGIN
  SELECT id INTO STRICT v_pending
  FROM public.booking_statuses
  WHERE name = 'pending';

  SELECT id INTO STRICT v_confirmed
  FROM public.booking_statuses
  WHERE name = 'confirmed';

  SELECT string_agg(
    format(
      'site=%s a=%s[%s,%s) b=%s[%s,%s)',
      a.site_id,
      a.id,
      a.check_in,
      a.check_out,
      b.id,
      b.check_in,
      b.check_out
    ),
    '; '
    ORDER BY a.site_id, a.check_in, a.id, b.id
  )
  INTO v_conflicts
  FROM public.bookings AS a
  INNER JOIN public.bookings AS b
    ON a.site_id = b.site_id
   AND a.id < b.id
   AND a.status_id = ANY (ARRAY[v_pending, v_confirmed])
   AND b.status_id = ANY (ARRAY[v_pending, v_confirmed])
   AND daterange(a.check_in, a.check_out, '[)')
       && daterange(b.check_in, b.check_out, '[)');

  IF v_conflicts IS NOT NULL THEN
    RAISE EXCEPTION
      'bookings_no_overlap pre-check failed: overlapping pending/confirmed rows: %',
      v_conflicts
      USING ERRCODE = 'P0001',
            HINT = 'Cancel or adjust conflicting bookings before adding bookings_no_overlap.';
  END IF;

  -- Bake seed status ids into the constraint (EXCLUDE WHERE must be immutable).
  -- ACCESS EXCLUSIVE while GiST is rebuilt (see header).
  EXECUTE format(
    $sql$
      ALTER TABLE public.bookings
        DROP CONSTRAINT IF EXISTS bookings_no_overlap;

      ALTER TABLE public.bookings
        ADD CONSTRAINT bookings_no_overlap
        EXCLUDE USING gist (
          site_id WITH =,
          daterange(check_in, check_out, '[)') WITH &&
        )
        WHERE (status_id = ANY (ARRAY[%s, %s]::integer[]))
    $sql$,
    v_pending,
    v_confirmed
  );
END
$mig$;

COMMENT ON CONSTRAINT bookings_no_overlap ON public.bookings IS
  'No overlapping pending/confirmed stays on the same site (#80/#82). Half-open daterange [check_in, check_out). Re-adding rebuilds GiST under ACCESS EXCLUSIVE. Map 23P01 in Phase D create RPC.';

COMMENT ON CONSTRAINT bookings_dates_chk ON public.bookings IS
  'Stay must be at least one night. Overlap guarded by bookings_no_overlap (#80).';

COMMIT;

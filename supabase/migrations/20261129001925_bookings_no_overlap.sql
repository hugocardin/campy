-- #80: prevent double-booking on the same site for active statuses.
-- pending/confirmed occupy [check_in, check_out); cancelled/refunded do not.
-- Create RPC (Phase D write) must map exclusion_violation (23P01) to a
-- friendly "dates no longer available" error.
--
-- Amended after live apply (2026-11-29, #82/#83): added overlap pre-check,
-- ACCESS EXCLUSIVE note, table lock, and capped conflict listing for greenfield.
-- Live already had the constraint from the original body; follow-up
-- `20261129005404` was a one-shot rebuild (do not copy unconditional DROP+ADD).
--
-- WARNING: DROP + ADD rebuilds the GiST index under an ACCESS EXCLUSIVE lock
-- on public.bookings. Fine at current size; do not treat re-runs as free.
-- Idempotent.

BEGIN;

CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;

DO $mig$
DECLARE
  v_pending integer;
  v_confirmed integer;
  v_conflicts text;
  v_conflict_n integer;
BEGIN
  SELECT id INTO STRICT v_pending
  FROM public.booking_statuses
  WHERE name = 'pending';

  SELECT id INTO STRICT v_confirmed
  FROM public.booking_statuses
  WHERE name = 'confirmed';

  -- Hold writers out of the race between pre-check and ADD CONSTRAINT.
  LOCK TABLE public.bookings IN SHARE ROW EXCLUSIVE MODE;

  SELECT COUNT(*)::integer
  INTO v_conflict_n
  FROM public.bookings AS a
  INNER JOIN public.bookings AS b
    ON a.site_id = b.site_id
   AND a.id < b.id
   AND a.status_id = ANY (ARRAY[v_pending, v_confirmed])
   AND b.status_id = ANY (ARRAY[v_pending, v_confirmed])
   AND daterange(a.check_in, a.check_out, '[)')
       && daterange(b.check_in, b.check_out, '[)');

  SELECT string_agg(line, '; ' ORDER BY line)
  INTO v_conflicts
  FROM (
    SELECT format(
      'site=%s a=%s[%s,%s) b=%s[%s,%s)',
      a.site_id,
      a.id,
      a.check_in,
      a.check_out,
      b.id,
      b.check_in,
      b.check_out
    ) AS line
    FROM public.bookings AS a
    INNER JOIN public.bookings AS b
      ON a.site_id = b.site_id
     AND a.id < b.id
     AND a.status_id = ANY (ARRAY[v_pending, v_confirmed])
     AND b.status_id = ANY (ARRAY[v_pending, v_confirmed])
     AND daterange(a.check_in, a.check_out, '[)')
         && daterange(b.check_in, b.check_out, '[)')
    ORDER BY a.site_id, a.check_in, a.id, b.id
    LIMIT 50
  ) AS sample;

  IF v_conflicts IS NOT NULL THEN
    RAISE EXCEPTION
      'bookings_no_overlap pre-check failed: % overlapping pending/confirmed pair(s): %',
      v_conflict_n,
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

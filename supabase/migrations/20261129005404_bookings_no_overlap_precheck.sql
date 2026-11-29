-- #82: clear pre-check before (re)adding bookings_no_overlap.
--
-- Applied live as a one-shot so DBs that ran the original 001925 (no pre-check)
-- got the listing path once. On DBs that already had the constraint, overlapping
-- pending/confirmed rows cannot exist, so the pre-check is a no-op and the
-- DROP+ADD only rebuilds GiST under ACCESS EXCLUSIVE — do not copy this
-- unconditional rebuild pattern. Greenfield pre-check+lock lives in the amended
-- `20261129001925` body (#83 review).
--
-- WARNING: DROP CONSTRAINT + ADD CONSTRAINT EXCLUDE rebuilds the GiST index
-- under an ACCESS EXCLUSIVE lock on public.bookings. Fine while the table is
-- small; avoid re-running casually on a busy large table.
--
-- If overlapping pending/confirmed rows already exist (seed / staging), the
-- pre-check RAISE lists conflicting pairs instead of a raw 23P01 for one pair.
-- Idempotent.

BEGIN;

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
  'No overlapping pending/confirmed stays on the same site (#80/#82). '
  'Half-open daterange [check_in, check_out). Re-adding rebuilds GiST under '
  'ACCESS EXCLUSIVE. Map 23P01 in Phase D create RPC → DB_DATES_UNAVAILABLE.';

COMMIT;

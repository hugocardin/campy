-- #80: prevent double-booking on the same site for active statuses.
-- pending/confirmed occupy [check_in, check_out); cancelled/refunded do not.
-- Create RPC (Phase D write) must map exclusion_violation (23P01) to a
-- friendly "dates no longer available" error.
-- Idempotent.

BEGIN;

CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;

DO $mig$
DECLARE
  v_pending integer;
  v_confirmed integer;
BEGIN
  SELECT id INTO STRICT v_pending
  FROM public.booking_statuses
  WHERE name = 'pending';

  SELECT id INTO STRICT v_confirmed
  FROM public.booking_statuses
  WHERE name = 'confirmed';

  -- Bake seed status ids into the constraint (EXCLUDE WHERE must be immutable).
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
  'No overlapping pending/confirmed stays on the same site (#80). Half-open daterange [check_in, check_out). Map 23P01 in Phase D create RPC.';

COMMENT ON CONSTRAINT bookings_dates_chk ON public.bookings IS
  'Stay must be at least one night. Overlap guarded by bookings_no_overlap (#80).';

COMMIT;

-- D7 review: claim lock for idempotent send + persist locale for Phase F.
-- Server-owned columns — not granted to authenticated.
-- Idempotent.

BEGIN;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS confirmation_email_claimed_at timestamptz;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS confirmation_locale text;

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_confirmation_locale_check;

ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_confirmation_locale_check
  CHECK (
    confirmation_locale IS NULL
    OR confirmation_locale IN ('en-CA', 'fr-CA')
  );

COMMENT ON COLUMN public.bookings.confirmation_email_claimed_at IS
  'D7: set when send-booking-confirmation claims a send attempt (stale after 5m). Server-owned.';

COMMENT ON COLUMN public.bookings.confirmation_locale IS
  'D7: en-CA|fr-CA stamped at confirm (UI locale). Edge Function prefers this over invoke body. Server-owned.';

COMMIT;

-- Issue 190: confirmation_locale stores UI locales `en` / `fr` / `es`.
-- Timestamp is after main's latest migration (20261224060000).

BEGIN;

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_confirmation_locale_check;

ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_confirmation_locale_check
  CHECK (
    confirmation_locale IS NULL
    OR confirmation_locale IN ('en', 'fr', 'es')
  );

COMMENT ON COLUMN public.bookings.confirmation_locale IS
  'D7: en|fr|es stamped at confirm (UI locale). Edge Function prefers this over invoke body. Server-owned.';

COMMIT;

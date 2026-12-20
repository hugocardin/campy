-- Issue 155: confirmation_locale stores UI locales `en` / `fr`.
-- Clean break from regional `en-CA` / `fr-CA` stamps.
-- Drop the old CHECK before remapping rows; the previous constraint only
-- allows `en-CA` / `fr-CA`, so the UPDATEs would fail on existing bookings.

BEGIN;

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_confirmation_locale_check;

UPDATE public.bookings
SET confirmation_locale = 'en'
WHERE confirmation_locale = 'en-CA';

UPDATE public.bookings
SET confirmation_locale = 'fr'
WHERE confirmation_locale = 'fr-CA';

ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_confirmation_locale_check
  CHECK (
    confirmation_locale IS NULL
    OR confirmation_locale IN ('en', 'fr')
  );

COMMENT ON COLUMN public.bookings.confirmation_locale IS
  'D7: en|fr stamped at confirm (UI locale). Edge Function prefers this over invoke body. Server-owned.';

COMMIT;

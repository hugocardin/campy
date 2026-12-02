-- #93: retry metadata for unsent booking confirmation emails.
-- Server-owned columns — not granted to authenticated.
-- Idempotent.

BEGIN;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS confirmation_email_attempt_count integer NOT NULL DEFAULT 0;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS confirmation_email_last_error text;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS confirmation_email_last_attempt_at timestamptz;

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_confirmation_email_attempt_count_check;

ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_confirmation_email_attempt_count_check
  CHECK (confirmation_email_attempt_count >= 0);

COMMENT ON COLUMN public.bookings.confirmation_email_attempt_count IS
  '#93: counted failed confirmation-email sends (excludes resend_not_configured soft skips). Cap stops the sweeper. Server-owned.';

COMMENT ON COLUMN public.bookings.confirmation_email_last_error IS
  '#93: last confirmation-email failure / skip reason (e.g. resend_not_configured, resend_failed, no_email). Cleared by record_confirmation_email_outcome(success) / Edge Function on successful send. Server-owned.';

COMMENT ON COLUMN public.bookings.confirmation_email_last_attempt_at IS
  '#93: when the app last invoked send-booking-confirmation for this row (success or failure). Used for sweeper backoff. Server-owned.';

-- Sweeper candidates: confirmed + unsent. status_id not baked in (lookup may drift).
CREATE INDEX IF NOT EXISTS bookings_confirmation_email_unsent_idx
  ON public.bookings (updated_at DESC)
  WHERE confirmation_email_sent_at IS NULL;

COMMIT;

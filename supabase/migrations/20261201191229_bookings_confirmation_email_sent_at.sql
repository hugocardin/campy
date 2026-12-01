-- D7: stamp when booking confirmation email was successfully sent (Resend).
-- Server-owned column — not granted to authenticated (same as Stripe/commission).
-- Idempotent.

BEGIN;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS confirmation_email_sent_at timestamptz;

COMMENT ON COLUMN public.bookings.confirmation_email_sent_at IS
  'D7: set by send-booking-confirmation Edge Function after Resend accepts the email. NULL = not sent (or skipped). Not granted to authenticated.';

COMMIT;

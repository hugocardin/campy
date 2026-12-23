-- #196 slice 2: server-owned stamps for park-ops booking emails.
-- Owner confirmation notify + daily arrivals digest are idempotent via these
-- columns / table. Not granted to authenticated. Idempotent.
-- Do not apply to shared/live Supabase from this PR — apply after merge.

BEGIN;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS owner_notification_sent_at timestamptz;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS owner_notification_claimed_at timestamptz;

COMMENT ON COLUMN public.bookings.owner_notification_sent_at IS
  '#196: set after park owner / admin confirmation emails are attempted successfully. NULL = not sent. Server-owned; not granted to authenticated.';

COMMENT ON COLUMN public.bookings.owner_notification_claimed_at IS
  '#196: set when send-park-ops-email claims an owner confirmation send (stale after 5m). Server-owned.';

CREATE TABLE IF NOT EXISTS public.park_arrivals_digest_sends (
  campground_id uuid NOT NULL REFERENCES public.campgrounds (id) ON DELETE CASCADE,
  digest_on date NOT NULL,
  claimed_at timestamptz,
  sent_at timestamptz,
  last_error text,
  PRIMARY KEY (campground_id, digest_on)
);

COMMENT ON TABLE public.park_arrivals_digest_sends IS
  '#196: one row per park per digest date. Service-role only; prevents duplicate daily arrivals emails.';

ALTER TABLE public.park_arrivals_digest_sends ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.park_arrivals_digest_sends FROM PUBLIC;
REVOKE ALL ON TABLE public.park_arrivals_digest_sends FROM anon, authenticated;
GRANT ALL ON TABLE public.park_arrivals_digest_sends TO service_role;

COMMIT;

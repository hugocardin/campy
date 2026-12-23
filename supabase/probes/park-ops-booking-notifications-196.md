# Probe: park-ops booking notifications (#196 slice 2)

Migration (do not apply from the PR; apply after merge):

- `20261224010000_park_ops_booking_notifications.sql`

Edge Function: `send-park-ops-email` (`verify_jwt` pinned). Guest confirmation
stays on `send-booking-confirmation`.

## Secrets

Same Resend secrets as D7. App host still does not need `RESEND_*`.
Optional `BOOKING_CONFIRMATION_INVOKE_SECRET` reuses the guest header.

## Confirm path

`simulateBookingPaymentAction` still `after()`s the guest email, then owner /
admin notify. Either mail error is logged and ignored.

## Digest cron

`/api/cron/arrivals-digest` (Bearer `CRON_SECRET`). Today's date is the
America/Toronto calendar day. Parks with zero confirmed arrivals are skipped.

## Deploy after merge

1. Apply the migration on the shared project.
2. `npx supabase functions deploy send-park-ops-email --project-ref ccitrcywfpsowdzgovkt`

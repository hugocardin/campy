# Probe: booking confirmation emails (D7)

Migrations (applied live):

- `20261201191229_bookings_confirmation_email_sent_at.sql`
- `20261201191747_bookings_confirmation_email_claim_locale.sql`

Edge Function: `send-booking-confirmation`
(`supabase/functions/send-booking-confirmation`). JWT verification pinned in
`supabase/config.toml` (`verify_jwt = true` — never deploy with `--no-verify-jwt`).

App hook: `simulateBookingPaymentAction` stamps `confirmation_locale`, then
`after(() => requestBookingConfirmationEmail(...))` only when
`outcome === "confirmed"`. Phase F Stripe confirm should call the same helper.

## Secrets (do not invent values)

Set on the **Supabase project** (Dashboard → **Edge Functions** → **Secrets**):

| Name | Required for merge? | Purpose |
| --- | --- | --- |
| `RESEND_API_KEY` | **no** (D9) | Needed to actually send; without it function returns `503 resend_not_configured` and confirm still succeeds |
| `RESEND_FROM` | no | From header; default `Campy <onboarding@resend.dev>` |
| `BOOKING_CONFIRMATION_INVOKE_SECRET` | no | If set, require header `x-campy-booking-email-secret` (also set on app host) |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are injected automatically.

**Guest confirm is never blocked** by missing Resend or send failures: the app
schedules the invoke in `after()` and treats all email errors as soft-fail.

**Resend account/secrets (parked → D9):** do **not** block D7 merge. When ready:

1. Create a Resend account + API key.
2. Production: verify a sending domain and set `RESEND_FROM` (e.g.
   `Campy <bookings@yourdomain.com>`). Sandbox `onboarding@resend.dev` only
   delivers to the Resend account owner — the function logs a warning when that
   default is used.
3. Set secrets on Edge Functions; redeploy if needed:
   `npx supabase functions deploy send-booking-confirmation --project-ref ccitrcywfpsowdzgovkt`
4. Optional retry sweeper: [#93](https://github.com/hugocardin/campy/issues/93)
   (`probes/booking-confirmation-email-retry-93.md`).

App host does **not** need `RESEND_*`. Optional:
`BOOKING_CONFIRMATION_INVOKE_SECRET` (same value as the Edge secret).

## 0. Column inventory

```sql
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'bookings'
  AND column_name LIKE 'confirmation_%'
ORDER BY 1;

SELECT has_column_privilege(
  'authenticated',
  'public.bookings',
  'confirmation_email_sent_at',
  'SELECT'
);
-- false (same for claimed_at / locale)
```

## 1. Function auth

Guest / anon JWT → `403 service_role_required`.

Service role Bearer → proceeds (role check + pinned `verify_jwt`).

## 2. Happy path

1. Confirm a booking (`simulate_booking_payment(..., true)` with
   `CAMPY_SIMULATED_PAYMENTS=1`) or use an existing confirmed row with a real
   `profiles.email`.
2. Invoke with service_role.

Expect:

- Without `RESEND_API_KEY`: `503 resend_not_configured` (claim not taken)
- With key: `200 ok` + `confirmation_email_sent_at` set; Resend
  `Idempotency-Key: booking-confirmation/<uuid>`
- Second invoke: `200 skipped: already_sent`
- Concurrent claim: second may get `skipped: claim_in_progress`

## 3. Locale

After D5 Pay success, `bookings.confirmation_locale` is `en-CA` or `fr-CA`.
Function prefers the column over the invoke body (Phase F webhook can omit body
locale).

## 4. Follow-ups

- ✅ Cron sweeper for `confirmed AND confirmation_email_sent_at IS NULL` —
  [#93](https://github.com/hugocardin/campy/issues/93) /
  `probes/booking-confirmation-email-retry-93.md` (same `CRON_SECRET` pattern
  as hold sweep; soft without Resend).
- D9: create Resend account + set Edge secrets.

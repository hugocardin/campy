# Probe: booking confirmation emails (D7)

Migration: `20261201191229_bookings_confirmation_email_sent_at.sql` (applied live).

Edge Function: `send-booking-confirmation` (`supabase/functions/send-booking-confirmation`).

App hook: `simulateBookingPaymentAction` → `requestBookingConfirmationEmail` after
`outcome === "confirmed"` only (not pending holds / payment_failed / hold_expired).
Phase F Stripe confirm should call the same helper / function.

## Secrets (do not invent values)

Set on the **Supabase project** (Dashboard → **Edge Functions** → **Secrets**), not
in the Next.js host env:

| Name | Required | Purpose |
| --- | --- | --- |
| `RESEND_API_KEY` | yes (to actually send) | [Resend API key](https://resend.com/api-keys) |
| `RESEND_FROM` | no | From header; default `Campy <onboarding@resend.dev>` |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are injected automatically for Edge
Functions.

**Resend setup (Hugo):**

1. Create a Resend account + API key.
2. For production: verify a sending domain and set `RESEND_FROM` to e.g.
   `Campy <bookings@yourdomain.com>`.
3. Sandbox: leave `RESEND_FROM` unset (uses `onboarding@resend.dev`) — Resend only
   delivers to the account owner’s email until a domain is verified.
4. Deploy / redeploy the function after secrets change if needed:
   `npx supabase functions deploy send-booking-confirmation --project-ref ccitrcywfpsowdzgovkt`
   (or Dashboard / MCP deploy).

App host does **not** need `RESEND_*` — it invokes the function with the existing
service-role client (`SUPABASE_SERVICE_ROLE_KEY`).

## 0. Column inventory

```sql
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'bookings'
  AND column_name = 'confirmation_email_sent_at';
-- timestamptz, YES

-- Authenticated must NOT have SELECT on this column (server-owned).
SELECT has_column_privilege(
  'authenticated',
  'public.bookings',
  'confirmation_email_sent_at',
  'SELECT'
);
-- false
```

## 1. Function auth (expect 403 for guest JWT)

With a guest session JWT:

```bash
curl -sS -X POST \
  "$SUPABASE_URL/functions/v1/send-booking-confirmation" \
  -H "Authorization: Bearer $GUEST_ACCESS_TOKEN" \
  -H "apikey: $ANON_KEY" \
  -H "Content-Type: application/json" \
  -d '{"booking_id":"<uuid>","locale":"en-CA"}'
# {"ok":false,"error":"service_role_required"}
```

## 2. Happy path (service_role + confirmed booking)

1. Create a pending hold (`create_booking`) then confirm
   (`simulate_booking_payment(..., true)` with `CAMPY_SIMULATED_PAYMENTS=1`), **or**
   use an existing `confirmed` booking for a live guest with a real `profiles.email`.
2. Invoke:

```bash
curl -sS -X POST \
  "$SUPABASE_URL/functions/v1/send-booking-confirmation" \
  -H "Authorization: Bearer $SERVICE_ROLE_KEY" \
  -H "apikey: $SERVICE_ROLE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"booking_id":"<confirmed-uuid>","locale":"en-CA"}'
```

Expect:

- Without `RESEND_API_KEY`: `503` `{ "ok": false, "error": "resend_not_configured" }`
- With key + sendable email: `200` `{ "ok": true, "booking_id": "...", "resend_id": "..." }`
  and `bookings.confirmation_email_sent_at` set.
- Second invoke: `200` `{ "ok": true, "skipped": "already_sent", ... }` (idempotent).

## 3. Skip / refuse cases

| Case | Result |
| --- | --- |
| Status not `confirmed` (e.g. pending) | `409` `not_confirmed` |
| Soft-deleted / `.invalid` email | `200` `skipped: no_email` |
| Unknown id | `404` `not_found` |

## 4. App path smoke

With `CAMPY_SIMULATED_PAYMENTS=1` and secrets configured: book → **Pay (success)** →
guest inbox gets confirmation (park, site, first/last night, total). Check
server logs if Resend is unset (`resend_not_configured`); booking UI still succeeds.

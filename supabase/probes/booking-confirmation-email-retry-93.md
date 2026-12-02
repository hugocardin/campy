# Probe: confirmation-email retry sweeper (#93)

Follow-up from D7 / [#92](https://github.com/hugocardin/campy/pull/92)
([thread](https://github.com/hugocardin/campy/pull/92#discussion_r4759558776)).

Migration (applied live):

- `20261202052928_bookings_confirmation_email_retry.sql`

Route: `GET|POST /api/cron/booking-confirmation-email-sweep`  
(same Bearer `CRON_SECRET` as hold / park-media).

## Behaviour

1. Lists `status = confirmed` AND `confirmation_email_sent_at IS NULL` within a
   **14-day** `updated_at` recency window (confirm-time proxy).
2. Skips rows over the **attempt cap (8)**, with a fresh claim (<5m), or still
   inside backoff.
3. Re-invokes Edge Function `send-booking-confirmation` (claim +
   `Idempotency-Key` from #92).
4. Persists `confirmation_email_attempt_count` /
   `confirmation_email_last_error` /
   `confirmation_email_last_attempt_at`.

**Soft-fail (D9):** missing `RESEND_API_KEY` → function `503
resend_not_configured`. Sweeper records `last_error`, does **not** burn the
attempt budget, and returns **HTTP 200** with `softFailed` counts. Cron /
Actions must stay green without Resend secrets.

## Secrets

| Name | Where | Notes |
| --- | --- | --- |
| `CRON_SECRET` | App host (+ optional Actions) | Bearer for the cron route. Unset → 401. |
| `CAMPY_APP_URL` | Optional Actions | Base URL for workflow_dispatch invoke. |
| `RESEND_*` | Edge Functions only | **Not** required for the sweeper HTTP path (D9). |

## Schedules

- **Vercel Cron:** `vercel.json` → daily `25 12 * * *` GET.
- **GitHub Actions:** `.github/workflows/booking-confirmation-email-cron.yml`
  (`workflow_dispatch`; soft-skip when secrets unset).

Manual:

```bash
curl -sS -X POST \
  -H "Authorization: Bearer $CRON_SECRET" \
  "$CAMPY_APP_URL/api/cron/booking-confirmation-email-sweep"
```

Expect `200` + JSON `{ ok: true, sent, softFailed, failed, … }` even when
Resend is unset (`softFailed >= 1`).

## Column inventory

```sql
SELECT column_name, data_type, column_default, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'bookings'
  AND column_name IN (
    'confirmation_email_attempt_count',
    'confirmation_email_last_error',
    'confirmation_email_last_attempt_at'
  )
ORDER BY 1;

SELECT has_column_privilege(
  'authenticated',
  'public.bookings',
  'confirmation_email_attempt_count',
  'SELECT'
);
-- false (same for last_error / last_attempt_at)
```

## Units

- Policy: `lib/bookings/confirmation-email-retry.test.ts`
- Cron HTTP: `lib/bookings/confirmation-email-retry-cron-handler.test.ts`
- Sweep orchestration: `lib/bookings/confirmation-email-retry-run.test.ts`

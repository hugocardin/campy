# Probe: confirmation-email retry sweeper (#93)

Follow-up from D7 / [#92](https://github.com/hugocardin/campy/pull/92)
([thread](https://github.com/hugocardin/campy/pull/92#discussion_r4759558776)).

Migrations (applied live):

- `20261202052928_bookings_confirmation_email_retry.sql`
- `20261202164628_bookings_confirmation_email_retry_review_fix.sql`
  (`record_confirmation_email_outcome` RPC + retry index)

Route: `GET|POST /api/cron/booking-confirmation-email-sweep`  
(same Bearer `CRON_SECRET` as hold / park-media).

## Behaviour

1. Lists `status = confirmed` AND `confirmation_email_sent_at IS NULL` within a
   **14-day** `updated_at` recency window (confirm-time proxy from RPCs — there
   is no generic `updated_at` trigger on `bookings`) **and**
   `check_out >= today` (UTC) so we do not email after the stay has ended.
2. Skips rows over the **attempt cap (8)**, with a fresh claim (<5m), or still
   inside backoff. Orders by `last_attempt_at ASC NULLS FIRST` to avoid
   starving older due rows.
3. Re-invokes Edge Function `send-booking-confirmation` (claim +
   `Idempotency-Key: booking-confirmation/<id>` from #92).
4. Persists via `record_confirmation_email_outcome` (atomic counted increment;
   `success` clears `last_error` even after `sent_at` is stamped).
5. Stops starting new invokes after a **45s** wall-clock budget and reports
   `deferred` so the route returns JSON before `maxDuration`.

**Soft-fail (D9):** missing `RESEND_API_KEY` → function `503
resend_not_configured`. Sweeper records `last_error`, does **not** burn the
attempt budget, and returns **HTTP 200** with `softFailed` counts. Cron /
Actions must stay green without Resend secrets.

**At-least-once gap (accepted):** Resend Idempotency-Key expires after ~24h. If
Resend accepted a send but stamping `sent_at` failed, a sweep more than 24h
later may send a second email.

**`resend_idempotency_conflict`:** respect function `retryable` — concurrent
in-flight → retry; invalid payload for same key → terminal.

## Secrets

| Name | Where | Notes |
| --- | --- | --- |
| `CRON_SECRET` | App host (+ optional Actions) | Bearer for the cron route. Unset → 401. |
| `CAMPY_APP_URL` | Optional Actions | Base URL for workflow_dispatch invoke. |
| `RESEND_*` | Edge Functions only | **Not** required for the sweeper HTTP path (D9). |

## Schedules

- **Vercel Cron (primary):** `vercel.json` → daily `25 12 * * *` GET.
  Backoff / 1h soft-poll constants describe policy for **manual** or future
  more-frequent runs; with daily cron the first retry after a failed confirm
  may wait up to ~24h. Faster cadence can land with D9 (Actions `schedule` or
  `pg_cron` + `pg_net`, like hold sweep).
- **GitHub Actions:** `.github/workflows/booking-confirmation-email-cron.yml`
  (`workflow_dispatch`; soft-skip when secrets unset).

Manual:

```bash
curl -sS -X POST \
  -H "Authorization: Bearer $CRON_SECRET" \
  "$CAMPY_APP_URL/api/cron/booking-confirmation-email-sweep"
```

Expect `200` + JSON `{ ok: true, sent, softFailed, failed, capped, deferred, … }`
even when Resend is unset (`softFailed >= 1`).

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

SELECT proname FROM pg_proc
WHERE pronamespace = 'public'::regnamespace
  AND proname = 'record_confirmation_email_outcome';
```

## Units

- Policy: `lib/bookings/confirmation-email-retry.test.ts`
- Cron HTTP: `lib/bookings/confirmation-email-retry-cron-handler.test.ts`
- Sweep orchestration: `lib/bookings/confirmation-email-retry-run.test.ts`
- Persist wiring: `lib/bookings/request-confirmation-email.test.ts`

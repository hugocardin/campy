# Probe: pending hold TTL + overlap pre-check + account-deleted sign-out (#82)

Migrations (applied live; in-repo files match stamps):

- `20261129005356_bookings_pending_hold_ttl.sql` — `hold_expires_at`, stub TTL trigger, open-pending cap, `cancel_expired_booking_holds`
- `20261129005404_bookings_no_overlap_precheck.sql` — one-shot conflict listing + GiST rebuild (do not copy)
- `20261129010236_bookings_hold_review_fix.sql` — advisory lock, clamp, expiry-aware cap, trigger order, backfill, anonymize cancels pending
- `20261129010932_bookings_hold_pg_cron.sql` — pg_cron `*/5` sweeper; INSERT-only inline cancel; re-enter pending fresh 2h window; restore anonymize PII comments
- `20261129011331_bookings_pending_since.sql` — `pending_since` for stay-pending clamp; daily `purge-cron-job-run-details`
- Companion: `20261129001925_bookings_no_overlap.sql` amended for greenfield (lock + capped listing)

SQL is source of truth: TTL **30 minutes**; max hold **2 hours** from `pending_since`; max open pending **3** / user.

## 0. Inventory

```sql
SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'bookings'
  AND column_name = 'hold_expires_at';

SELECT indexname FROM pg_indexes
WHERE schemaname = 'public' AND indexname = 'bookings_pending_hold_expires_at_idx';

SELECT proname FROM pg_proc
WHERE proname IN (
  'cancel_expired_booking_holds',
  'bookings_pending_hold_guard',
  '_campy_booking_status_id'
);

SELECT tgname FROM pg_trigger
WHERE tgrelid = 'public.bookings'::regclass AND NOT tgisinternal
ORDER BY tgname;
-- trg_bookings_10_require_live_guest, trg_bookings_20_pending_hold_guard
```

## 1. Stub TTL + sweeper (rollback)

```sql
BEGIN;

DO $probe$
DECLARE
  v_site uuid;
  v_user uuid;
  v_pending int;
  v_id uuid;
  v_exp timestamptz;
  v_n int;
  v_status int;
BEGIN
  SELECT id INTO v_site FROM public.sites LIMIT 1;
  SELECT id INTO v_user FROM public.profiles WHERE deleted_at IS NULL LIMIT 1;
  SELECT id INTO v_pending FROM public.booking_statuses WHERE name = 'pending';

  INSERT INTO public.bookings (user_id, site_id, check_in, check_out, total_price, status_id)
  VALUES (v_user, v_site, DATE '2031-04-01', DATE '2031-04-03', 10, v_pending)
  RETURNING id, hold_expires_at INTO v_id, v_exp;

  IF v_exp IS NULL OR v_exp <= clock_timestamp()
     OR v_exp > clock_timestamp() + interval '31 minutes' THEN
    RAISE EXCEPTION 'unexpected stub hold_expires_at %', v_exp;
  END IF;

  UPDATE public.bookings
  SET hold_expires_at = clock_timestamp() - interval '1 minute'
  WHERE id = v_id;

  v_n := public.cancel_expired_booking_holds(10);
  IF v_n < 1 THEN
    RAISE EXCEPTION 'sweeper cancelled % (expected >= 1)', v_n;
  END IF;

  SELECT status_id INTO v_status FROM public.bookings WHERE id = v_id;
  IF v_status IS DISTINCT FROM (SELECT id FROM public.booking_statuses WHERE name = 'cancelled') THEN
    RAISE EXCEPTION 'expected cancelled after sweep';
  END IF;
END $probe$;

ROLLBACK;
```

## 2. Open-pending cap (rollback)

```sql
BEGIN;

DO $cap$
DECLARE
  v_site uuid;
  v_user uuid;
  v_pending int;
  v_sqlstate text;
  i int;
BEGIN
  SELECT id INTO v_site FROM public.sites LIMIT 1;
  SELECT id INTO v_user FROM public.profiles WHERE deleted_at IS NULL LIMIT 1;
  SELECT id INTO v_pending FROM public.booking_statuses WHERE name = 'pending';

  FOR i IN 1..3 LOOP
    INSERT INTO public.bookings (user_id, site_id, check_in, check_out, total_price, status_id)
    VALUES (
      v_user,
      v_site,
      (DATE '2031-05-01' + (i * 10)),
      (DATE '2031-05-03' + (i * 10)),
      10,
      v_pending
    );
  END LOOP;

  BEGIN
    INSERT INTO public.bookings (user_id, site_id, check_in, check_out, total_price, status_id)
    VALUES (v_user, v_site, DATE '2031-06-01', DATE '2031-06-03', 10, v_pending);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
    IF v_sqlstate IS DISTINCT FROM 'U0002' THEN
      RAISE EXCEPTION 'expected U0002, got %', v_sqlstate;
    END IF;
  END;
  IF v_sqlstate IS NULL THEN
    RAISE EXCEPTION 'expected 4th pending to fail with U0002';
  END IF;
END $cap$;

ROLLBACK;
```

App: `U0002` → `DB_TOO_MANY_PENDING_HOLDS` (`lib/supabase/db-utils.ts`).

## 3. Overlap pre-check message (optional)

With two overlapping pending rows on the same site, re-running the pre-check DO block (or
`20261129005404`) should `P0001` listing both ids — not a bare `23P01`. Live table is
normally empty; skip unless staging has seed conflicts.

## 4. Cron route

| Env | Where | Notes |
| --- | --- | --- |
| `CRON_SECRET` | App host (+ optional Actions) | Bearer for `/api/cron/booking-hold-sweep` |
| `SUPABASE_SERVICE_ROLE_KEY` | App host | RPC `cancel_expired_booking_holds` |

- **Primary:** Supabase `pg_cron` job `cancel-expired-booking-holds` → `SELECT public.cancel_expired_booking_holds(500)` every 5 min (applied in `20261129010932`).
- **Backup:** Vercel Cron daily `20 12 * * *` GET (Hobby-safe; do not use `*/5` on Hobby — deploy fails).
- Manual / Actions: `.github/workflows/booking-hold-cron.yml` (`workflow_dispatch`; overlapping runs OK via SKIP LOCKED).
- Smoke:

```bash
curl -sS -X POST -H "Authorization: Bearer $CRON_SECRET" \
  "$CAMPY_APP_URL/api/cron/booking-hold-sweep"
# {"ok":true,"cancelled":N,"limit":500}
```

Verify pg_cron:

```sql
SELECT jobid, jobname, schedule, command
FROM cron.job
WHERE jobname IN (
  'cancel-expired-booking-holds',
  'purge-cron-job-run-details'
)
ORDER BY jobname;
```

Phase D create RPC should also cancel expired holds inline (caller + overlapping site/dates) before INSERT — cron is cleanup; trigger only releases the caller's expired holds on INSERT.

## 5. Account-deleted sign-out (#82 item 3)

- Copy: `DB_ACCOUNT_DELETED` → “This account has been deleted.” (en) / “Ce compte a été supprimé.” (fr).
- Helper: `redirectIfAccountDeleted` / `signOutDeletedAccount` in `lib/bookings/account-deleted.ts` (`server-only`, not a `"use server"` export).
- Redirect → `/auth?reason=account-deleted` (`routes.authAccountDeleted` uses `AUTH_REASON_ACCOUNT_DELETED`).
- AuthPage: live sessions always redirect away (ignore crafted/stale `?reason=`); notice only when signed out.
- Wire at the end of Phase D create/cancel booking server actions when they land (create RPC still stubbed). Do not catch `NEXT_REDIRECT`.

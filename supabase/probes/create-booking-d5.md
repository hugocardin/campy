# Probe: create_booking + simulate_booking_payment (D5)

Migrations: `20261201175114_create_booking_rpc.sql` + review
`20261201180518_create_booking_review_fix.sql` +
`20261201181025_create_booking_review_followup.sql` (apply live).

**App host:** `CAMPY_SIMULATED_PAYMENTS=1` required for create/simulate actions and the book UI.

## 0. Inventory

```sql
SELECT proname, pg_get_function_identity_arguments(oid) AS args
FROM pg_proc
WHERE pronamespace = 'public'::regnamespace
  AND proname IN (
    'create_booking',
    'simulate_booking_payment',
    'cancel_pending_booking_hold'
  )
ORDER BY 1;

SELECT has_function_privilege('authenticated', 'public.create_booking(uuid,date,date,uuid)', 'EXECUTE');
-- true
SELECT has_function_privilege('authenticated', 'public.simulate_booking_payment(uuid,boolean)', 'EXECUTE');
-- false (service_role only after review fix)
SELECT has_function_privilege('authenticated', 'public.cancel_pending_booking_hold(uuid)', 'EXECUTE');
-- true
SELECT has_function_privilege('anon', 'public.create_booking(uuid,date,date,uuid)', 'EXECUTE');
-- false
SELECT has_table_privilege('authenticated', 'public.bookings', 'INSERT');
-- false
```

## 1. Happy path + simulated pay (rollback)

```sql
BEGIN;

DO $probe$
DECLARE
  v_site uuid;
  v_user uuid;
  v_id uuid;
  v_status text;
  v_outcome text;
  v_price numeric;
BEGIN
  SELECT s.id INTO v_site
  FROM public.sites AS s
  JOIN public.campgrounds AS c ON c.id = s.campground_id
  WHERE c.active = true
  LIMIT 1;

  SELECT id INTO v_user
  FROM public.profiles
  WHERE deleted_at IS NULL
  LIMIT 1;

  -- service_role path (auth.uid() NULL in SQL Editor)
  SELECT id, status_name, total_price
  INTO v_id, v_status, v_price
  FROM public.create_booking(
    v_site,
    DATE '2032-07-01',
    DATE '2032-07-03',
    v_user
  );

  IF v_status IS DISTINCT FROM 'pending' OR v_price IS NULL OR v_price <= 0 THEN
    RAISE EXCEPTION 'unexpected create_booking result % %', v_status, v_price;
  END IF;

  SELECT status_name, outcome
  INTO v_status, v_outcome
  FROM public.simulate_booking_payment(v_id, true);

  IF v_status IS DISTINCT FROM 'confirmed'
     OR v_outcome IS DISTINCT FROM 'confirmed' THEN
    RAISE EXCEPTION 'expected confirmed/confirmed, got % %', v_status, v_outcome;
  END IF;
END $probe$;

ROLLBACK;
```

## 2. Blocked dates → U0004 (rollback)

Insert a block overlapping the stay, call `create_booking`, expect SQLSTATE `U0004`, then ROLLBACK.

## 3. Expired hold release (#84) (rollback)

Insert a pending booking, then `UPDATE hold_expires_at` to the past (the hold guard **revives** a past expiry on INSERT). `create_booking` for the same site/dates should cancel the expired row and succeed.

## 4. Simulated pay failure cancels (rollback)

`create_booking` then `simulate_booking_payment(..., false)` → `cancelled`.

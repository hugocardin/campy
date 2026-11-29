# Probe: site availability blocks (D4 / #86)

Migrations (applied live; in-repo files match stamps):

- `20261129211038_site_availability_blocks.sql` — table + EXCLUDE + RLS + helper
- `20261129211745_site_availability_blocks_review_fix.sql` — created_by harden, owner SELECT-only, fail-closed helper, max nights, block↔booking triggers + site lock
- `20261129212134_site_availability_blocks_review_followup.sql` — invalid booking ranges skip U0004; READ COMMITTED note on lock (stamp may sync after apply)

## 0. Inventory

```sql
SELECT conname FROM pg_constraint
WHERE conrelid = 'public.site_availability_blocks'::regclass
ORDER BY conname;
-- includes site_availability_blocks_no_overlap, site_availability_blocks_max_nights_chk

SELECT policyname, cmd FROM pg_policies
WHERE tablename = 'site_availability_blocks'
ORDER BY policyname;
-- platform_admin CRUD + park_owner SELECT only (no owner INSERT/UPDATE/DELETE)

SELECT has_function_privilege(
  'authenticated', 'public.site_dates_blocked(uuid, date, date)', 'execute'
) AS auth_exec; -- false

SELECT has_function_privilege(
  'service_role', 'public.site_dates_blocked(uuid, date, date)', 'execute'
) AS service_exec; -- true
```

## 1. Overlap / fail-closed / live-booking refuse

```sql
BEGIN;

DO $probe$
DECLARE
  v_site uuid;
  v_user uuid;
  v_pending int;
BEGIN
  SELECT s.id INTO v_site FROM public.sites AS s LIMIT 1;
  SELECT p.id INTO v_user FROM public.profiles AS p WHERE p.deleted_at IS NULL LIMIT 1;
  v_pending := public._campy_booking_status_id('pending');
  IF v_site IS NULL OR v_user IS NULL OR v_pending IS NULL THEN
    RAISE EXCEPTION 'probe needs site + live profile + pending status';
  END IF;

  -- Fail closed
  IF NOT public.site_dates_blocked(v_site, NULL, CURRENT_DATE) THEN
    RAISE EXCEPTION 'expected fail-closed true for NULL check_in';
  END IF;

  INSERT INTO public.site_availability_blocks (site_id, starts_on, ends_on, note)
  VALUES (v_site, DATE '2099-08-01', DATE '2099-08-03', 'probe');

  -- Block over live booking must fail U0003
  INSERT INTO public.bookings (
    user_id, site_id, check_in, check_out, total_price, status_id
  ) VALUES (
    v_user, v_site, DATE '2099-08-10', DATE '2099-08-12', 1, v_pending
  );

  BEGIN
    INSERT INTO public.site_availability_blocks (site_id, starts_on, ends_on)
    VALUES (v_site, DATE '2099-08-10', DATE '2099-08-11');
    RAISE EXCEPTION 'expected U0003';
  EXCEPTION
    WHEN SQLSTATE 'U0003' THEN NULL;
  END;

  -- Booking over block must fail U0004
  BEGIN
    INSERT INTO public.bookings (
      user_id, site_id, check_in, check_out, total_price, status_id
    ) VALUES (
      v_user, v_site, DATE '2099-08-01', DATE '2099-08-02', 1, v_pending
    );
    RAISE EXCEPTION 'expected U0004';
  EXCEPTION
    WHEN SQLSTATE 'U0004' THEN NULL;
  END;
END;
$probe$;

ROLLBACK;
```

## 2. D5 consumption

1. `PERFORM public._campy_lock_site_availability(p_site_id);`
2. Inline-release expired holds; validate live guest.
3. If `site_dates_blocked(...)` OR rely on `trg_bookings_refuse_blocked_dates` → guest `DB_DATES_UNAVAILABLE`.
4. INSERT booking; map `bookings_no_overlap` `23P01` the same way.

D7: set-based `NOT EXISTS` on `site_availability_blocks` + booking overlap predicate inside the search RPC.

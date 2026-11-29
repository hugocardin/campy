# Probe: site availability blocks (D4)

Migration (applied live; in-repo file matches stamp):

- `20261129211038_site_availability_blocks.sql` — table + EXCLUDE + RLS + `site_dates_blocked`

## 0. Inventory

```sql
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'site_availability_blocks'
ORDER BY ordinal_position;

SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'public.site_availability_blocks'::regclass
ORDER BY conname;
-- expect site_availability_blocks_no_overlap:
-- EXCLUDE USING gist (site_id WITH =, daterange(starts_on, ends_on, '[)') WITH &&)

SELECT policyname, cmd
FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'site_availability_blocks'
ORDER BY policyname;

SELECT has_table_privilege('anon', 'public.site_availability_blocks', 'select') AS anon_select;
-- false

SELECT has_function_privilege(
  'authenticated',
  'public.site_dates_blocked(uuid, date, date)',
  'execute'
) AS auth_exec_site_dates_blocked;
-- true
```

## 1. Overlap EXCLUDE + helper

```sql
BEGIN;

DO $probe$
DECLARE
  v_site uuid;
  v_blocked boolean;
BEGIN
  SELECT s.id INTO v_site FROM public.sites AS s LIMIT 1;
  IF v_site IS NULL THEN
    RAISE EXCEPTION 'probe needs at least one site';
  END IF;

  INSERT INTO public.site_availability_blocks (site_id, starts_on, ends_on, note)
  VALUES (v_site, DATE '2099-07-04', DATE '2099-07-06', 'probe block');

  -- Overlap must fail
  BEGIN
    INSERT INTO public.site_availability_blocks (site_id, starts_on, ends_on)
    VALUES (v_site, DATE '2099-07-05', DATE '2099-07-07');
    RAISE EXCEPTION 'expected exclusion_violation';
  EXCEPTION
    WHEN exclusion_violation THEN
      NULL; -- ok
  END;

  -- Adjacent OK
  INSERT INTO public.site_availability_blocks (site_id, starts_on, ends_on)
  VALUES (v_site, DATE '2099-07-06', DATE '2099-07-08');

  v_blocked := public.site_dates_blocked(
    v_site, DATE '2099-07-04', DATE '2099-07-05'
  );
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'expected site_dates_blocked true for overlapping stay';
  END IF;

  v_blocked := public.site_dates_blocked(
    v_site, DATE '2099-07-10', DATE '2099-07-12'
  );
  IF v_blocked THEN
    RAISE EXCEPTION 'expected site_dates_blocked false for clear stay';
  END IF;
END;
$probe$;

ROLLBACK;
```

## 2. D5 / D7 consumption note

Create-booking (D5):

```sql
IF public.site_dates_blocked(p_site_id, p_check_in, p_check_out) THEN
  -- raise / return the same guest-facing dates-unavailable path as bookings_no_overlap
END IF;
```

Date search (D7): exclude sites where `site_dates_blocked` is true **or** a pending/confirmed booking overlaps the guest stay (`bookings_no_overlap` predicate).

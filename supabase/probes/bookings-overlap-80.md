# Probe: bookings overlap + profile anonymize (#80)

Migrations (applied live; in-repo files match stamps):

- `20261129001925_bookings_no_overlap.sql` — `btree_gist` + `bookings_no_overlap` EXCLUDE (pre-check + ACCESS EXCLUSIVE note; follow-up rebuild in `20261129005404` / #82)
- `20261129001953_profiles_anonymize_for_deletion.sql` — `profiles.deleted_at` + `anonymize_profile_for_deletion`
- `20261129002624_profiles_anonymize_review_fix.sql` — service_role-only EXECUTE; demote role; sync skip; last-admin ignores `deleted_at`
- `20261129003045_profiles_anonymize_drop_guc.sql` — drop unused anonymize GUC; add `_campy_caller_is_live()`

## 0. Inventory

```sql
SELECT extname, n.nspname AS schema
FROM pg_extension e
JOIN pg_namespace n ON n.oid = e.extnamespace
WHERE extname = 'btree_gist';
-- btree_gist | extensions

SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'public.bookings'::regclass
  AND conname = 'bookings_no_overlap';
-- EXCLUDE USING gist (site_id WITH =, daterange(check_in, check_out, '[)') WITH &&)
-- WHERE (status_id = ANY (ARRAY[1, 2]))  -- pending, confirmed

SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'profiles'
  AND column_name = 'deleted_at';
-- deleted_at

SELECT proname
FROM pg_proc
WHERE proname IN (
  'anonymize_profile_for_deletion',
  'reject_profile_delete_when_bookings'
);
```

## 1. Overlap EXCLUDE

```sql
BEGIN;

DO $probe$
DECLARE
  v_site uuid;
  v_user uuid;
  v_other uuid;
  v_pending int;
  v_cancelled int;
  v_overlap_failed boolean := false;
BEGIN
  SELECT id INTO v_site FROM public.sites LIMIT 1;
  SELECT id INTO v_user FROM public.profiles WHERE deleted_at IS NULL LIMIT 1;
  SELECT id INTO v_other
  FROM public.profiles
  WHERE id IS DISTINCT FROM v_user AND deleted_at IS NULL
  LIMIT 1;
  SELECT id INTO v_pending FROM public.booking_statuses WHERE name = 'pending';
  SELECT id INTO v_cancelled FROM public.booking_statuses WHERE name = 'cancelled';

  INSERT INTO public.bookings (user_id, site_id, check_in, check_out, total_price, status_id)
  VALUES (v_user, v_site, DATE '2028-03-01', DATE '2028-03-05', 10, v_pending);

  BEGIN
    INSERT INTO public.bookings (user_id, site_id, check_in, check_out, total_price, status_id)
    VALUES (v_other, v_site, DATE '2028-03-03', DATE '2028-03-07', 10, v_pending);
  EXCEPTION WHEN exclusion_violation THEN
    v_overlap_failed := true;
  END;
  IF NOT v_overlap_failed THEN
    RAISE EXCEPTION 'expected exclusion_violation';
  END IF;

  -- Adjacent (check_out = next check_in) OK with '[)'
  INSERT INTO public.bookings (user_id, site_id, check_in, check_out, total_price, status_id)
  VALUES (v_other, v_site, DATE '2028-03-05', DATE '2028-03-08', 10, v_pending);

  -- Cancelled may overlap pending
  INSERT INTO public.bookings (user_id, site_id, check_in, check_out, total_price, status_id)
  VALUES (v_other, v_site, DATE '2028-03-01', DATE '2028-03-05', 10, v_cancelled);
END $probe$;

ROLLBACK;
```

App: PostgREST `23P01` → `DB_DATES_UNAVAILABLE` (`lib/supabase/db-utils.ts`). Wire that in the Phase D create RPC path.

## 2. Anonymize (rollback)

```sql
BEGIN;

SELECT public.anonymize_profile_for_deletion('<non_admin_user_id>'::uuid);

SELECT id, email, full_name, deleted_at IS NOT NULL AS soft_deleted
FROM public.profiles
WHERE id = '<non_admin_user_id>'::uuid;
-- email = deleted-<uuid>@anonymized.invalid; full_name NULL; soft_deleted true

-- Idempotent
SELECT public.anonymize_profile_for_deletion('<non_admin_user_id>'::uuid);

ROLLBACK;
```

**Delete-account / admin path (app — one server action; service_role RPC only):**

1. `rpc('anonymize_profile_for_deletion', { p_user_id })` via service-role client
2. Auth Admin on the same user: email = `_campy_anonymized_email(id)`; clear phone + `raw_user_meta_data`; ban; revoke sessions/refresh tokens. Keep `auth.users` — do **not** `deleteUser` when history must stay.
3. If Auth half fails after step 1: profile is already tombstoned; retry Auth scrub/ban.

Last live `platform_admin` anonymize → `P0001`. Soft-deleted admins do not count toward last-admin.

Editable allow-list columns must be NULL after anonymize (probe when adding profile PII).

## 3. Write-caller helpers

```sql
-- JWT live guest → true / true
-- Soft-deleted JWT → false / false (after anonymize; roll back)
-- No JWT (SQL Editor / service_role) → _campy_caller_is_live false;
--   _campy_write_caller_allowed true when trusted writer
SELECT public._campy_caller_is_live() AS live,
       public._campy_write_caller_allowed() AS write_ok;

-- Target guest for admin/cron (service_role only; authenticated has no EXECUTE)
SELECT public._campy_profile_is_live('<user_id>'::uuid);
-- false after anonymize; true for live profiles

-- Table trigger: INSERT for soft-deleted user_id → U0001 (app: DB_ACCOUNT_DELETED);
-- missing profile → FK 23503; UPDATE with unchanged user_id is a no-op skip
DO $live$
DECLARE
  v_site uuid;
  v_deleted uuid;
  v_pending int;
  v_sqlstate text;
BEGIN
  SELECT id INTO v_site FROM public.sites LIMIT 1;
  SELECT id INTO v_deleted FROM public.profiles WHERE deleted_at IS NOT NULL LIMIT 1;
  SELECT id INTO v_pending FROM public.booking_statuses WHERE name = 'pending';
  IF v_deleted IS NULL THEN
    RAISE NOTICE 'skip soft-deleted insert probe: no deleted_at profile in DB';
    RETURN;
  END IF;
  BEGIN
    INSERT INTO public.bookings (user_id, site_id, check_in, check_out, total_price, status_id)
    VALUES (v_deleted, v_site, DATE '2029-06-01', DATE '2029-06-03', 10, v_pending);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
    IF v_sqlstate IS DISTINCT FROM 'U0001' THEN
      RAISE EXCEPTION 'expected U0001 for soft-deleted guest, got %', v_sqlstate;
    END IF;
  END;
  IF v_sqlstate IS NULL THEN
    RAISE EXCEPTION 'expected soft-deleted insert to fail with U0001';
  END IF;
END $live$;
```

# Probe: bookings overlap + profile anonymize (#80)

Migrations (applied live; in-repo files match stamps):

- `20261129001925_bookings_no_overlap.sql` — `btree_gist` + `bookings_no_overlap` EXCLUDE
- `20261129001953_profiles_anonymize_for_deletion.sql` — `profiles.deleted_at` + `anonymize_profile_for_deletion`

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

**Delete-account / admin path (app):**

1. `rpc('anonymize_profile_for_deletion', { p_user_id })`
2. Auth Admin: ban user + set anonymized email (keep `auth.users` row — do **not** `deleteUser` when booking history must stay; cascade would hit RESTRICT / BEFORE DELETE trigger)
3. Sign out / revoke sessions

Last `platform_admin` anonymize → `P0001`.

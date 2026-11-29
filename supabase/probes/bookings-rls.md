# Probe: bookings RLS (#55)

Migrations (apply in order; do not rewrite already-applied bodies):

- `20261128233404_bookings_rls.sql` — live-applied initial harden (INSERT/UPDATE grants; keep as applied)
- `20261128233902_bookings_rls_select_only.sql` — SELECT-only + `my_owned_site_ids()` + dates CHECK + column SELECT
- `20261128234324_bookings_rls_select_columns.sql` — column SELECT allow-list (commission/Stripe omitted)

## Policy matrix

| Actor | SELECT | INSERT / UPDATE / DELETE |
| --- | --- | --- |
| **anon** | no grant | no grant |
| **auth guest** | own rows (`user_id = auth.uid()`) | no grant (Phase D RPC / service_role) |
| **park owner** | bookings on owned sites (`my_owned_site_ids()`) | no grant (Phase E) |
| **platform_admin** | all | no client grant (service_role / future admin RPC) |
| **service_role** | bypass RLS | bypass RLS |

Notes:

- PostgREST RLS denial returns **0 rows**, not always a hard error.
- `user_id` FK is **ON DELETE RESTRICT** on purpose (keep history). Hard-delete of a user with bookings fails — use `anonymize_profile_for_deletion` (#80).
- Overlap `EXCLUDE` (`bookings_no_overlap`) landed in `20261129001925` (#80). Write RPCs still Phase D.
- `user_roles.code = 'admin'` is not unscoped here.

## 0. Snapshot / inventory

```sql
SELECT c.relrowsecurity
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relname = 'bookings';
-- true

SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'public.bookings'::regclass
ORDER BY conname;
-- bookings_user_id_fkey → profiles(id) ON DELETE RESTRICT
-- bookings_dates_chk → CHECK (check_out > check_in)
-- bookings_no_overlap → EXCLUDE gist (site_id =, daterange '[)' &&) WHERE status_id IN (1,2)

SELECT policyname, cmd, roles, qual
FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'bookings'
ORDER BY cmd, policyname;
-- three SELECT policies only

SELECT has_table_privilege('authenticated', 'public.bookings', 'INSERT') AS auth_ins;
-- false

SELECT column_name
FROM information_schema.column_privileges
WHERE table_schema = 'public' AND table_name = 'bookings'
  AND grantee = 'authenticated' AND privilege_type = 'SELECT'
ORDER BY column_name;
-- id, user_id, site_id, check_in, check_out, nights, total_price, status_id,
-- created_at, updated_at — NOT commission_amount / stripe_*
```

## 1. JWT-sim visibility (seeded booking)

```sql
BEGIN;

INSERT INTO public.bookings (user_id, site_id, check_in, check_out, total_price, status_id)
VALUES (
  '<guest_user_id>'::uuid,
  '<site_id>'::uuid,
  CURRENT_DATE + 30,
  CURRENT_DATE + 32,
  100,
  (SELECT id FROM public.booking_statuses WHERE name = 'pending')
)
RETURNING id;

SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<guest_user_id>', 'role', 'authenticated')::text,
  true
);
SELECT count(*) FROM public.bookings; -- 1

SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<other_user_id>', 'role', 'authenticated')::text,
  true
);
SELECT count(*) FROM public.bookings; -- 0

SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<owner_id>', 'role', 'authenticated')::text,
  true
);
SELECT count(*) FROM public.bookings; -- 1

SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<platform_admin_id>', 'role', 'authenticated')::text,
  true
);
SELECT count(*) FROM public.bookings; -- 1

ROLLBACK;
```

## 2. Anon / grant checks

Anon `GET /rest/v1/bookings` → **42501 permission denied**.

Authenticated JWT `POST`/`PATCH` → permission denied (no INSERT/UPDATE grant).

## 3. App pairing

`countMyBookings` filters by `user_id`. RLS denial still returns `count: 0` with `error: null` — when the list UI ships, pair with section 1.

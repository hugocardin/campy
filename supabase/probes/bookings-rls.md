# Probe: bookings RLS (#55)

Migration: `20261128233404_bookings_rls.sql` (applied live).

## Policy matrix

| Actor | SELECT | INSERT | UPDATE | DELETE |
| --- | --- | --- | --- | --- |
| **anon** | no grant | no grant | no grant | no grant |
| **auth guest** | own rows (`user_id = auth.uid()`) | own (`WITH CHECK`) | own (`USING` + `WITH CHECK`) | no policy / no grant |
| **park owner** | bookings on sites whose `campgrounds.owner_id = auth.uid()` | none | none | none |
| **platform_admin** | all | all | all | all |
| **service_role** | bypass RLS (unchanged grants) | same | same | same |

Notes:

- PostgREST RLS denial returns **0 rows** / no mutation, not always a hard error.
- `user_roles.code = 'admin'` is **not** unscoped here — park ownership is via `campgrounds.owner_id`. Unscoped `admin` role can wait for Phase E.
- Owner writes (confirm/cancel) deferred to Phase E.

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

SELECT policyname, cmd, roles, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'bookings'
ORDER BY cmd, policyname;

SELECT grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND table_name = 'bookings'
  AND grantee IN ('anon', 'authenticated')
ORDER BY grantee, privilege_type;
-- authenticated: SELECT, INSERT, UPDATE only; anon: none

SELECT has_function_privilege('anon', 'public.is_site_park_owner(uuid)', 'execute') AS anon_exec,
       has_function_privilege('authenticated', 'public.is_site_park_owner(uuid)', 'execute') AS auth_exec;
-- false, true
```

## 1. JWT-sim visibility (seeded booking)

Throwaway seed (service / SQL Editor as postgres), then simulate roles. Clean up after.

```sql
-- IDs from a live active park (example: Alice Lake AL-1):
-- site_id, guest_user_id (role user), owner_id, other_user_id, platform_admin_id, status pending=1

BEGIN;

INSERT INTO public.bookings (user_id, site_id, check_in, check_out, total_price, status_id)
VALUES (
  '<guest_user_id>'::uuid,
  '<site_id>'::uuid,
  CURRENT_DATE + 30,
  CURRENT_DATE + 32,
  100,
  1
)
RETURNING id;

-- Guest owner of the row
SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<guest_user_id>', 'role', 'authenticated')::text,
  true
);
SELECT count(*) FROM public.bookings; -- expect 1

-- Other authenticated guest
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<other_user_id>', 'role', 'authenticated')::text,
  true
);
SELECT count(*) FROM public.bookings; -- expect 0 (RLS denial → 0 rows)

-- Park owner
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<owner_id>', 'role', 'authenticated')::text,
  true
);
SELECT count(*) FROM public.bookings; -- expect 1

-- Platform admin
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<platform_admin_id>', 'role', 'authenticated')::text,
  true
);
SELECT count(*) FROM public.bookings; -- expect 1

ROLLBACK; -- or DELETE the throwaway booking if committed
```

## 2. Anon / grant checks

```sql
SELECT has_table_privilege('anon', 'public.bookings', 'SELECT') AS anon_sel,  -- false
       has_table_privilege('anon', 'public.bookings', 'INSERT') AS anon_ins,  -- false
       has_table_privilege('authenticated', 'public.bookings', 'DELETE') AS auth_del, -- false
       has_table_privilege('authenticated', 'public.bookings', 'SELECT') AS auth_sel; -- true
```

Anon `GET /rest/v1/bookings` → **401/permission denied** or empty (no SELECT grant).

## 3. App pairing

`countMyBookings` filters by `user_id`. RLS denial still returns `count: 0` with `error: null` — when the list UI ships, pair with a seeded-owner visibility probe (section 1) so empty ≠ “policy broken”.

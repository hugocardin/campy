# Probe: park ops E1 (owner/admin dashboard)

Run **after** applying `migrations/20261210010000_park_ops_e1_dashboard.sql`.

## 0. Helpers + policies

```sql
SELECT has_function_privilege(
  'authenticated', 'public.can_manage_campground(uuid)', 'execute'
) AS auth_can_manage; -- true

SELECT has_function_privilege(
  'anon', 'public.can_manage_campground(uuid)', 'execute'
) AS anon_can_manage; -- false

SELECT tablename, policyname, cmd
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'campgrounds', 'sites', 'campground_amenities', 'site_amenities',
    'site_availability_blocks'
  )
  AND policyname LIKE '%park_ops%'
ORDER BY tablename, policyname;

SELECT policyname FROM pg_policies
WHERE schemaname = 'storage' AND tablename = 'objects'
  AND policyname LIKE 'park_media_park_ops%'
ORDER BY policyname;
```

## 1. JWT simulation (owner vs other park)

```sql
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<owner-uuid>', 'role', 'authenticated')::text,
  true
);
SELECT public.can_manage_campground('<owned-campground-uuid>'::uuid); -- true
SELECT public.can_manage_campground('<other-campground-uuid>'::uuid); -- false
SELECT count(*) FROM public.get_campgrounds_admin(); -- owned only
ROLLBACK;
```

## 2. Support admin any park

```sql
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<admin-uuid>', 'role', 'authenticated')::text,
  true
);
SELECT public.is_support_admin(); -- true
SELECT public.can_manage_campground('<any-campground-uuid>'::uuid); -- true
ROLLBACK;
```

## 3. Guest / user denied RPC

```sql
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<user-uuid>', 'role', 'authenticated')::text,
  true
);
-- expect 42501 park_ops required
SELECT * FROM public.get_campgrounds_admin();
ROLLBACK;
```

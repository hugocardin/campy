# Probe: park ops E1 (owner/admin dashboard)

Run **after** applying:

- `migrations/20261210010000_park_ops_e1_dashboard.sql`
- `migrations/20261210020000_park_ops_e1_review_fix.sql`

Hugo product rules (source of truth):

- **platform_admin only:** create/delete campground, commission, activate/inactivate, owner reassignment
- **owner + admin:** same park-content tools (scoped: owned vs any)

## 0. Helpers + policies

```sql
SELECT has_function_privilege(
  'authenticated', 'public.can_manage_campground(uuid)', 'execute'
) AS auth_can_manage; -- true

SELECT has_function_privilege(
  'authenticated', 'public.is_live_park_owner(uuid)', 'execute'
) AS auth_live_owner; -- true

SELECT policyname FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('campgrounds', 'sites', 'site_availability_blocks')
  AND policyname LIKE '%park_ops%'
ORDER BY 1;

SELECT tgname FROM pg_trigger
WHERE tgrelid IN ('public.campgrounds'::regclass, 'public.sites'::regclass)
  AND NOT tgisinternal
ORDER BY 1;
```

## 1. JWT — live owner vs demoted / other park

```sql
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<owner-uuid>', 'role', 'authenticated')::text,
  true
);
SELECT public.is_live_park_owner('<owned-campground-uuid>'::uuid); -- true
SELECT public.can_manage_campground('<owned-campground-uuid>'::uuid); -- true
SELECT public.can_manage_campground('<other-campground-uuid>'::uuid); -- false
SELECT count(*) FROM public.get_campgrounds_admin(); -- owned only
-- commission columns must be null for owners:
SELECT commission_type_id, commission_value, commission_type_name
FROM public.get_campgrounds_admin() LIMIT 1;
ROLLBACK;
```

Demoted (still `owner_id`, role=`user`): `is_live_park_owner` / `can_manage_campground` → false.

## 2. Support admin any park; commission masked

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
SELECT commission_type_id IS NULL AND commission_value IS NULL
FROM public.get_campgrounds_admin() LIMIT 1; -- true (masked)
ROLLBACK;
```

## 3. Write-side checks (owner JWT)

```sql
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<owner-uuid>', 'role', 'authenticated')::text,
  true
);

-- Other park name update → 0 rows
UPDATE public.campgrounds SET name = name
WHERE id = '<other-campground-uuid>';

-- Own park: owner_id / commission / active → 42501 platform_fields_locked
UPDATE public.campgrounds
SET commission_value = 1
WHERE id = '<owned-campground-uuid>';

UPDATE public.campgrounds
SET active = NOT active
WHERE id = '<owned-campground-uuid>';

-- Insert site into other park → RLS violation
INSERT INTO public.sites (campground_id, name, site_type_id, price_per_night_base, min_stay_nights, max_guests)
SELECT '<other-campground-uuid>', 'probe', id, 10, 1, 2
FROM public.site_types LIMIT 1;

-- Move site campground_id → 23514 campground_id_locked
UPDATE public.sites
SET campground_id = '<other-campground-uuid>'
WHERE id = '<owned-site-uuid>';

ROLLBACK;
```

## 4. Storage other-park prefix denied

With owner JWT, `storage.objects` INSERT under `{other-park-uuid}/cover/...` must fail `park_media_park_ops_insert`.

## 5. Guest / user denied RPC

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

## 6. Trusted writer (SQL editor / service_role)

As `postgres` (no JWT): updating `owner_id` / commission / `active` must succeed (trusted writer bypass). Confirm with a throwaway UPDATE inside a rolled-back transaction.

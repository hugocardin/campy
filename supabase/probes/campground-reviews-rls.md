# Probe: campground_reviews public read (#102 round 2)

Migrations:

- `20261206011300_campground_reviews.sql`
- `20261206012731_campground_reviews_review_fix.sql`
- `20261206013948_campground_reviews_review_round2.sql` — `booking_confirmed` denorm, matched column grants, `my_reviewed_booking_ids`
- `20261206021033_campground_reviews_block_owner_self_review.sql` — INSERT refuses park owners (`U0005` / `DETAIL = owner_self_review`)
- `20261206021100_campground_reviews_owner_self_review_direct.sql` — same guard via direct `campgrounds.owner_id`
- `20261206021116_campground_reviews_edited_at.sql` — `edited_at`, own-review RPC (#103 edit UI); keeps direct `owner_id` EXISTS guard
- `20261206021206_campground_reviews_edited_at_keep_owner_guard.sql` — live-only repair (no-op on fresh reset; EXISTS + edited_at)
- `20261206022456_campground_reviews_my_reviews_rpc.sql` — `my_campground_reviews(uuid)` returns own rows
- `20261206024118_campground_review_flags_moderation.sql` — flags table + hide/unhide RPC (#103)

## Policy matrix (public list)

| Actor | Public SELECT (`hidden_at IS NULL AND booking_confirmed`) | Sees `user_id` / `booking_id` |
| --- | --- | --- |
| **anon** | yes (column allow-list) | no grant |
| **auth (any)** | yes (same allow-list) | no grant — use `my_reviewed_booking_ids` for own booking ids |
| **auth own row** | `select_own` (incl. after cancel) | still no column grant; RPC for booking ids |
| **platform_admin** | all via admin SELECT policy | still no column grant on table |

## 0. Grants / policy inventory

```sql
SELECT column_name
FROM information_schema.column_privileges
WHERE table_schema = 'public'
  AND table_name = 'campground_reviews'
  AND grantee IN ('anon', 'authenticated')
  AND privilege_type = 'SELECT'
ORDER BY grantee, column_name;
-- anon + authenticated: id, campground_id, rating, body, author_display_name,
-- created_at, updated_at, edited_at, hidden_at, booking_confirmed
-- NOT user_id / booking_id

SELECT has_table_privilege('authenticated', 'public.campground_reviews', 'DELETE');
-- true (RLS delete_platform_admin still gates who can delete)

SELECT policyname, cmd, qual
FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'campground_reviews'
  AND policyname = 'campground_reviews_select_public';
-- USING: (hidden_at IS NULL AND booking_confirmed)
```

## 1. Anon + unrelated authenticated can read public reviews / stats

Requires at least one visible review row (seed or fixture). Replace `<campground_id>`.

```sql
BEGIN;

SET LOCAL ROLE anon;
RESET request.jwt.claims;

SELECT id, campground_id, rating
FROM public.campground_reviews
WHERE campground_id = '<campground_id>'::uuid
LIMIT 5;
-- expect rows (not permission denied for table bookings)

SELECT review_count, average_rating
FROM public.v_campground_review_stats
WHERE campground_id = '<campground_id>'::uuid;
-- expect one row when public reviews exist

SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', '00000000-0000-4000-8000-000000000099',
    'role', 'authenticated'
  )::text,
  true
);

SELECT id, rating
FROM public.campground_reviews
WHERE campground_id = '<campground_id>'::uuid
LIMIT 5;
-- unrelated user still sees public reviews

-- Must fail / omit privileged cols (PostgREST would 400; SQL raises):
-- SELECT user_id, booking_id FROM public.campground_reviews LIMIT 1;

ROLLBACK;
```

## 2. Cancelled booking drops from public list

```sql
-- After UPDATE bookings SET status_id = cancelled WHERE id = <booking_id>:
-- campground_reviews.booking_confirmed = false for that booking
-- anon SELECT no longer returns the row; stats exclude it
```

## 3. Park owner cannot review own park (#103)

Needs fixtures: (a) a confirmed past booking whose `campgrounds.owner_id` is the
guest, and (b) a confirmed past booking at a park the guest does **not** own.
`campground_id` in the INSERT is ignored — the trigger overwrites it from the
booking's site. Prefer creating fixtures inside the same `BEGIN … ROLLBACK`.

```sql
BEGIN;

-- --- Fixture setup (service / migration role) ---
-- Replace ids or insert temporary bookings with far-past check_out dates.
-- v_owner_booking: user_id = campground.owner_id, status confirmed, check_out < UTC today
-- v_guest_booking: user_id != that park's owner_id, same eligibility

-- 3a. Owner INSERT → U0005 / DETAIL = owner_self_review
SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', '<owner_user_id>',
    'role', 'authenticated'
  )::text,
  true
);

-- Expect U0005 / DETAIL = owner_self_review
INSERT INTO public.campground_reviews (booking_id, campground_id, rating, body)
VALUES (
  '<owner_booking_id>'::uuid,
  '<campground_id>'::uuid, -- ignored; trigger derives from booking site
  5,
  'should fail'
);

-- 3b. Other user on the owner's booking → U0005 / DETAIL = not_owner
SELECT set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', '00000000-0000-4000-8000-000000000099',
    'role', 'authenticated'
  )::text,
  true
);

-- Expect U0005 / DETAIL = not_owner
INSERT INTO public.campground_reviews (booking_id, campground_id, rating, body)
VALUES (
  '<owner_booking_id>'::uuid,
  '<campground_id>'::uuid,
  5,
  'other user should fail'
);

-- 3c. Non-owner guest INSERT still succeeds (guard must not be over-broad)
SELECT set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', '<guest_user_id>',
    'role', 'authenticated'
  )::text,
  true
);

INSERT INTO public.campground_reviews (booking_id, campground_id, rating, body)
VALUES (
  '<guest_booking_id>'::uuid,
  '<other_campground_id>'::uuid,
  4,
  'non-owner guest ok'
);
-- expect 1 row inserted (will roll back)

ROLLBACK;
```

## 4. `edited_at` rules (#103 / #111)

Trigger bumps `edited_at` only when the **row owner** changes `rating` or
`body` (after normalize). Admin hide, anonymize, and `booking_confirmed` sync
must leave `edited_at` alone. Whitespace-only / identical resubmits stay NULL
(or keep the previous timestamp).

```sql
BEGIN;
-- Replace <review_id> / <owner_user_id> / <platform_admin_id> with live ids.
-- Prefer a row with non-null body so 4b/4c have a stable normalized baseline.

CREATE TEMP TABLE edited_at_probe (
  step text PRIMARY KEY,
  edited_at timestamptz
) ON COMMIT DROP;

SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', '<owner_user_id>',
    'role', 'authenticated'
  )::text,
  true
);

-- 4a. Owner changes body → edited_at set
UPDATE public.campground_reviews
SET body = 'edited for probe'
WHERE id = '<review_id>'::uuid;

INSERT INTO edited_at_probe (step, edited_at)
SELECT 'after_4a', edited_at
FROM public.campground_reviews WHERE id = '<review_id>'::uuid;

SELECT edited_at IS NOT NULL AS edited_after_body
FROM edited_at_probe WHERE step = 'after_4a';
-- expect true

-- 4b. Owner saves identical body again → edited_at unchanged
UPDATE public.campground_reviews
SET body = 'edited for probe'
WHERE id = '<review_id>'::uuid;

SELECT r.edited_at IS NOT DISTINCT FROM p.edited_at AS edited_unchanged_identical
FROM public.campground_reviews AS r
CROSS JOIN edited_at_probe AS p
WHERE r.id = '<review_id>'::uuid AND p.step = 'after_4a';
-- expect true

-- 4c. Whitespace-only normalize → no bump
UPDATE public.campground_reviews
SET body = '  edited for probe  '
WHERE id = '<review_id>'::uuid;

SELECT r.edited_at IS NOT DISTINCT FROM p.edited_at AS edited_unchanged_whitespace
FROM public.campground_reviews AS r
CROSS JOIN edited_at_probe AS p
WHERE r.id = '<review_id>'::uuid AND p.step = 'after_4a';
-- expect true

RESET ROLE;

-- 4d. Admin hide (UPDATE hidden_at) → edited_at unchanged
SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', '<platform_admin_id>',
    'role', 'authenticated'
  )::text,
  true
);

UPDATE public.campground_reviews
SET hidden_at = now()
WHERE id = '<review_id>'::uuid;

SELECT r.edited_at IS NOT DISTINCT FROM p.edited_at AS edited_unchanged_admin_hide
FROM public.campground_reviews AS r
CROSS JOIN edited_at_probe AS p
WHERE r.id = '<review_id>'::uuid AND p.step = 'after_4a';
-- expect true

RESET ROLE;

-- 4e. Anonymize clears author_display_name only → edited_at unchanged
-- SQL Editor / postgres session is a trusted writer (_campy_is_trusted_profile_writer).
UPDATE public.campground_reviews
SET author_display_name = NULL
WHERE id = '<review_id>'::uuid;

SELECT r.edited_at IS NOT DISTINCT FROM p.edited_at AS edited_unchanged_anonymize
FROM public.campground_reviews AS r
CROSS JOIN edited_at_probe AS p
WHERE r.id = '<review_id>'::uuid AND p.step = 'after_4a';
-- expect true

ROLLBACK;
```

## 5. Flags + moderation (#103 / `20261206024118`)

Migrations tip: `20261206024118` + `campground_review_flags_moderation_review_fix`.

| Actor | Flag insert (RPC) | Hide/unhide RPC | See hidden reviews | Flags SELECT |
| --- | --- | --- | --- | --- |
| **anon** | no | no | no | no |
| **auth guest** | own; not own review; public only; 10/hour | no | no | own rows |
| **park owner** | yes (+ `is_owner_flag`) | yes (own parks; cannot unhide platform_admin hide) | yes (confirmed only) | own flags only |
| **admin** | yes | yes (any park; global role) | yes (confirmed only) | own flags only |
| **platform_admin** | yes | yes (any park) | yes (confirmed only) | all flags |

```sql
BEGIN;

-- Expect helpers:
SELECT public.can_moderate_campground_reviews('<campground_id>'::uuid);
-- true for owner/admin/platform_admin JWT; false otherwise

-- Flag (as authenticated guest JWT, not the review author):
SELECT public.flag_campground_review('<review_id>'::uuid, 'Inappropriate content');
-- expect uuid; second call → 23505; self-flag → U0005 DETAIL self_flag

-- Hide (as owner/admin JWT):
SELECT public.set_campground_review_hidden('<review_id>'::uuid, true, 'Spam');
-- hidden_at/by set; open flags → actioned; public SELECT drops the row

SELECT public.set_campground_review_hidden('<review_id>'::uuid, false, NULL);
-- clears hidden_at/by/reason

ROLLBACK;
```

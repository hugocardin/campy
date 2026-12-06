# Probe: campground_reviews public read (#102 round 2)

Migrations:

- `20261206011300_campground_reviews.sql`
- `20261206012731_campground_reviews_review_fix.sql`
- `20261206013948_campground_reviews_review_round2.sql` — `booking_confirmed` denorm, matched column grants, `my_reviewed_booking_ids`
- `20261206021033_campground_reviews_block_owner_self_review.sql` — INSERT refuses park owners (`U0005` / `DETAIL = owner_self_review`) via `my_owned_site_ids()`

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
-- created_at, updated_at, hidden_at, booking_confirmed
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

Needs a confirmed booking for a site whose campground.owner_id = the guest,
with `check_out` before UTC today and no existing review. Replace placeholders.

```sql
BEGIN;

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
  '<campground_id>'::uuid,
  5,
  'should fail'
);

ROLLBACK;
```

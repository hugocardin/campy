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
- `20261206023814_campground_reviews_my_reviews_stay_meta.sql` — same RPC + stay `site_name` / `check_in` / `check_out` (still no `booking_id`)
- `20261206024019_campground_reviews_list_pagination.sql` — public list keyset RPC + index `(campground_id, created_at DESC, id DESC)` (#103 pagination)
- `20261206024305_campground_reviews_my_reviews_left_join.sql` — LEFT JOIN bookings/sites so edit list never drops rows
- `20261206024732_campground_reviews_list_pagination_public_predicate.sql` — explicit public predicate + row-value keyset + RAISE on p_limit (#114 review)
- `20261206024118_campground_review_flags_moderation.sql` — flags table + hide/unhide RPC (#103)
- `20261206025204_campground_review_flags_moderation_review_fix.sql` — review-fix (grants, transitions)
- `20261206025942_campground_review_flags_moderation_owner_unhide.sql` — owner may only unhide own hides
- `20261206030453_campground_review_can_unhide.sql` — `campground_reviews_can_unhide` for UI gating
- `20261206030901_campground_review_can_unhide_moderate_only.sql` — can_unhide returns only moderatable hidden rows
- `20261206031723_admin_flagged_reviews_queue.sql` — support-admin queue RPCs + owner-hide audit flag (L2.4)
- `20261206031901_campground_review_owner_reply.sql` — `owner_reply` + `owner_replied_at`, `set_campground_review_owner_reply`, list RPC columns (#103 L2.5)
- `20261206032647_admin_flagged_reviews_queue_review_fix.sql` — trusted-path can_moderate; required hide reason; list cap + has_more; reopen dismissed flags (#117)
- `20261206032815_campground_review_owner_reply_review_fix.sql` — `owner_replied_by` (no public grant); park-owner-only write; `booking_confirmed` required; Unicode-space normalize; RPC returns `(id, campground_id)` (#118)
- `20261206033358_admin_flagged_reviews_queue_review_round2.sql` — final list ORDER BY; my_flagged omits dismissed; reopen dismissed only after edit (#117)
- `20261206033538_campground_review_owner_reply_review_round2.sql` — pair CHECK reply↔replied_at only (`owner_replied_by` nullable on SET NULL); ZW/BOM strip in normalize (#118)
- `20261206033831_admin_flagged_reviews_queue_review_round3.sql` — my_flagged omit dismissed only when edited_at > flag.created_at; reopen copies is_owner_flag (#117)
- `20261206034513_campground_review_owner_reply_zwj_preserve.sql` — strip ZWSP/WJ/BOM only; keep ZWNJ/ZWJ (#118)
- `20261206034828_campground_review_owner_reply_zwj_empty.sql` — ZWJ/ZWNJ-only → NULL via visibility test (#118)
- `20261206040854_owner_hide_flag_history.sql` — `source` (`report` | `owner_hide_audit`); partial unique on reports; owner hide appends audits (no upsert overwrite) (#103 from #117)
- `20261206040924_reopen_actioned_guest_flags_on_unhide.sql` — #120 race stamp (upsert body; not executable vs #119 partial unique; **keep for live stamp parity**)
- `20261206040945_admin_flagged_reviews_guest_context_behind_hide.sql` — initial queue guest-context list (superseded by 41901; #122 merged into #119)
- `20261206041031_reopen_actioned_report_flags_on_unhide.sql` — #120 race stamp (superseded; stamp parity)
- `20261206041144_owner_hide_flag_history_review_fix.sql` — trusted-path trigger forces `source=owner_hide_audit` (DEFAULT `'report'` runs before BEFORE INSERT) (#119)
- `20261206041236_owner_hide_flag_history_review_round2.sql` — owner_hide_audit append rate-cap (5/hour/review+owner); document open-only backfill count=0 (#119)
- `20261206041546_owner_hide_flag_history_review_round3.sql` — hide-cap DETAIL `hide_rate_limited`; scoped unhide reopen of actioned `source=report` (created_at ≤ hide; no edit after hide) (#119)
- `20261206041558_unhide_reopen_report_flags_semantics.sql` — #120 live stamp that briefly clobbered the fn (**keep exactly as applied**; not canonical)
- `20261206041730_owner_hide_flag_history_review_round4.sql` — restore canonical hide RPC after #120 `41558` clobber; fold elevated-unhide leave-actioned + owner dismiss-own-report; keep `hide_rate_limited` + scoped reopen (#119 owns fn; #120 probe-only)
- `20261206041814_owner_hide_flag_history_review_round5.sql` — owner-unhide reopen only reports filed after last edit and at/before this hide (edit-between-hides) (#119)
- `20261206041901_admin_flagged_reviews_guest_context_review_fix.sql` — context behind open `owner_hide_audit`; cap 20 actioned `source=report`; `context_flag_count` (#103/#122; now on #119 tip)
- `20261206041908_owner_hide_flag_history_review_round6.sql` — elevated unhide **dismisses** actioned `source=report` — **canonical hide RPC tip** (#119 owns fn; #120 probe-only)
- `20261206042231_admin_flagged_reviews_guest_context_rank_fix.sql` — rank context only within actioned `source=report` rows (#122)
- `20261206043719_role_at_hide_column.sql` — `hidden_by_role` (`owner` | `elevated`) stamped at hide; queue returns it (#103d). Live stamp applied.
- `20261206044307_role_at_hide_column_review_fix.sql` — REVOKE ALL + comments; elevated via `is_support_admin` (no backfill) (#103d)
- `20261206045926_strict_hide_role_checks.sql` — strict CHECK (role required when hidden); non-elevated unhide requires `hidden_by_role = owner`; `can_unhide` aligned (#103 leftovers from #123)
- `20261206050602_strict_hide_role_checks_review_fix.sql` — fail-closed NULL-role backfill; DROP redundant `hidden_by_role_chk`; DETAIL `cannot_unhide_elevated_hide` for demoted-admin; uid-based owner unhide kept (V1) (#124 review_fix)
- `20261206053851_owner_rehide_after_elevated_unhide.sql` — `elevated_unhide_at`; owner hide blocked after elevated unhide until guest edit (DETAIL `cannot_hide_elevated_unhide`) (#103 L2.4a)
- `20261206054514_owner_rehide_after_elevated_unhide_review_fix.sql` — REVOKE ALL on `elevated_unhide_at`; clarify permanent/per-review (#126 review_fix)
- `20261206054921_elevated_approve_dismiss_and_clear_on_hide.sql` — dismiss stamps `elevated_unhide_at`; elevated hide clears stamp (Hugo L2.4a)
- `20261206055211_dismiss_stamp_visible_only.sql` — dismiss stamps only when `hidden_at IS NULL` (#126 review_fix)
- `20261206055950_campground_review_can_hide.sql` — `campground_reviews_can_hide` UI pre-signal (no `elevated_unhide_at` SELECT) (#103/#126)
- `20261206060555_campground_review_can_hide_review_fix.sql` — clarify COMMENT (stamp gate only, not rate-limit) + `CAMPGROUND_REVIEWS_RPC_LIMIT_MAX` note (#127)
- `20261206202628_review_moderation_caps.sql` — `_campy_owner_hide_blocked` + `campground_reviews_moderation_caps` (single 51-cap); can_hide / set_hidden share helper (#103/#127)
- `20261206203239_review_moderation_caps_review_fix.sql` — search_path on helpers; `_campy_owner_unhide_allowed`; DROP unused `can_hide` / `can_unhide` (#136)

**Queue / hide tip (live):** moderation caps review_fix `20261206203239` (+ tip `202628`; can_hide tip `055950`/`060555` superseded by DROP; dismiss tip `055211`; hide tip `054921`; privilege `054514`). L2.4a keep-visible stamp on elevated unhide **and** visible-only dismiss; clear on elevated hide; owner Hide/Unhide gated via DEFINER `moderation_caps` (shared `_campy_owner_hide_blocked` / `_campy_owner_unhide_allowed`). Preserves `hide_rate_limited` / scoped reopen / elevated dismiss / `cannot_unhide_*`. Role column from `#103d` `043719`/`044307`.

**Merge order:** [#119](https://github.com/hugocardin/campy/pull/119) (includes #122; merged) → [#120](https://github.com/hugocardin/campy/pull/120) (probe; merged) → [#123](https://github.com/hugocardin/campy/pull/123) (role-at-hide) → [#124](https://github.com/hugocardin/campy/pull/124) (strict role CHECK) → L2.4a owner re-hide after elevated unhide → owner `can_hide` pre-signal → moderation caps + shared hide/unhide helpers. Leave [#103](https://github.com/hugocardin/campy/issues/103) open.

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
-- created_at, updated_at, edited_at, hidden_at, booking_confirmed,
-- owner_reply, owner_replied_at
-- NOT user_id / booking_id / hidden_by / hidden_reason / hidden_by_role /
-- owner_replied_by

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

## 4. `my_campground_reviews` stay labels (#112)

RPC returns `site_name` / `check_in` / `check_out` (not `booking_id`) for the
edit-select. Replace `<campground_id>` / `<guest_user_id>`.

```sql
BEGIN;

SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', '<guest_user_id>',
    'role', 'authenticated'
  )::text,
  true
);

SELECT id, rating, site_name, check_in, check_out, booking_confirmed
FROM public.my_campground_reviews('<campground_id>'::uuid);
-- expect stay columns populated when booking/site exist; null stay OK
-- (LEFT JOIN); no booking_id column

ROLLBACK;
```

Also confirm definition uses LEFT JOIN:

```sql
SELECT pg_get_functiondef('public.my_campground_reviews(uuid)'::regprocedure);
-- expect LEFT JOIN public.bookings / LEFT JOIN public.sites
```

## 7. `edited_at` rules (#103 / #111)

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

## 5. Public list keyset pagination (#103 / #114)

Index from `20261206024019`; RPC body from
`20261206024732_campground_reviews_list_pagination_public_predicate.sql`
(explicit `hidden_at IS NULL AND booking_confirmed`, row-value keyset,
`p_limit` 1..51 raises `22023`).

Replace placeholders. For 5c use a review the author owns that is hidden
(`hidden_at` set) — expect **0** rows from the public list RPC even though
`select_own` would see it via direct table SELECT.

```sql
BEGIN;

SET LOCAL ROLE anon;
RESET request.jwt.claims;

-- Index includes id for keyset
SELECT indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname = 'campground_reviews_campground_public_idx';
-- expect: (campground_id, created_at DESC, id DESC) WHERE …

-- First page (limit+1 detects hasMore in app)
SELECT id, created_at, rating
FROM public.list_public_campground_reviews(
  '<campground_id>'::uuid,
  51,   -- page_size + 1
  NULL,
  NULL
);
-- expect up to 51 rows, newest first (public only)

-- Cursor page: both after_* required together
SELECT id, created_at
FROM public.list_public_campground_reviews(
  '<campground_id>'::uuid,
  50,
  '<after_created_at>'::timestamptz,
  '<after_id>'::uuid
);
-- expect rows with (created_at, id) < cursor (DESC page order)

-- Mismatched cursor halves fail
SELECT *
FROM public.list_public_campground_reviews(
  '<campground_id>'::uuid,
  10,
  now(),
  NULL
);
-- expect error 22023 (both after_* null or both set)

-- p_limit above page_size+1 fails loud (no silent clamp)
SELECT *
FROM public.list_public_campground_reviews(
  '<campground_id>'::uuid,
  52,
  NULL,
  NULL
);
-- expect error 22023

RESET ROLE;

-- 5c. Author of a hidden review must still get 0 from the public list RPC
SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', '<hidden_review_author_id>',
    'role', 'authenticated'
  )::text,
  true
);

SELECT count(*)::int AS public_list_as_author
FROM public.list_public_campground_reviews(
  '<campground_id>'::uuid,
  50,
  NULL,
  NULL
)
WHERE id = '<hidden_review_id>'::uuid;
-- expect 0

-- Direct SELECT may still see own hidden row via select_own (control)
SELECT count(*)::int AS own_select_hidden
FROM public.campground_reviews
WHERE id = '<hidden_review_id>'::uuid;
-- expect 1 when author JWT is correct

RESET ROLE;

-- 5d. Tie-break: same created_at, page by id DESC (ROLLBACK fixture)
-- Requires a writable session (service_role / postgres). Skip if no fixture park.
/*
INSERT INTO public.campground_reviews (...minimal eligible cols...)
  — prefer three rows with identical created_at; then:
SELECT id FROM public.list_public_campground_reviews(park, 1, NULL, NULL);
-- page1 id = max(id) among the trio
SELECT id FROM public.list_public_campground_reviews(
  park, 1, same_ts, page1_id);
-- page2 id = middle
*/

ROLLBACK;
```

## 6. Flags + moderation (#103 / #115)

Migrations tip: `20261206024118` → `25204` → `25942` → `30453` → `30901`.

| Actor | Flag insert (RPC) | Hide/unhide RPC | See hidden reviews | Flags SELECT |
| --- | --- | --- | --- | --- |
| **anon** | no | no | no | no |
| **auth guest** | own; not own review; public only; 10/hour | no | no | own rows |
| **park owner** | yes (+ `is_owner_flag`) | yes (own parks; may only unhide own hides; UI uses `campground_reviews_moderation_caps`) | yes (confirmed only) | own flags only |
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
-- hidden_at/by/by_role set; open flags → actioned; public SELECT drops the row
-- non-elevated owner: APPENDS source=owner_hide_audit (open); DETAIL hide_rate_limited at cap
-- stamps hidden_by_role owner|elevated (#103d)

SELECT public.set_campground_review_hidden('<review_id>'::uuid, false, NULL);
-- clears hidden_at/by/reason/by_role; open owner_hide_audit → dismissed
-- see §6a–6e for reopen / dismiss rules (canonical tip 20261206041908); §6f for role-at-hide

ROLLBACK;
```

### 6a. Guest report → owner hide → owner unhide (happy path) (#120 probe / #119 body)

```sql
BEGIN;

-- Placeholders: <review_id> <guest_reporter_id> <park_owner_id>
-- Preconditions: guest source=report open; no edited_at (or edited_at < report.created_at).

SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<park_owner_id>', 'role', 'authenticated')::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<park_owner_id>', true);
SELECT public.set_campground_review_hidden('<review_id>'::uuid, true, 'Spam');

SELECT f.source, f.status
FROM public.campground_review_flags AS f
WHERE f.review_id = '<review_id>'::uuid
ORDER BY f.source, f.created_at;
-- expect: guest source=report → actioned; owner_hide_audit → open

SELECT public.set_campground_review_hidden('<review_id>'::uuid, false, NULL);

SELECT f.source, f.status, f.reporter_id = '<park_owner_id>'::uuid AS is_owner_row
FROM public.campground_review_flags AS f
WHERE f.review_id = '<review_id>'::uuid
ORDER BY f.source, f.created_at;
-- expect: guest source=report → open (reopened); owner_hide_audit → dismissed

ROLLBACK;
```

### 6b. Owner-unhide reopen scope — edit between hides (#119)

Canonical `set_campground_review_hidden` (tip `20261206041908` + `#103d` additive):
owner unhide reopens other reporters’ actioned `source=report` only when
`created_at <= v_hidden_at` **and**
`(edited_at IS NULL OR (edited_at <= v_hidden_at AND created_at > edited_at))`.
Elevated unhide **dismisses** actioned reports (§6c). Fill placeholders locally; `ROLLBACK`.

```sql
BEGIN;

-- Placeholders: <review_id> <guest_reporter_id> <park_owner_id>
-- Preconditions: guest report R exists (source=report); park owner can hide.

-- t0: guest report already open (or insert via flag_campground_review as guest JWT).
-- t1: owner hide → R becomes actioned
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<park_owner_id>', 'role', 'authenticated')::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<park_owner_id>', true);
SELECT public.set_campground_review_hidden('<review_id>'::uuid, true, 'temp hide 1');

SELECT status FROM public.campground_review_flags
WHERE review_id = '<review_id>'::uuid
  AND reporter_id = '<guest_reporter_id>'::uuid
  AND source = 'report';
-- expect actioned

-- Unhide (main-era / first cycle): leave R actioned if testing legacy path;
-- under tip, owner unhide would reopen only if report is post-edit — skip if
-- you need R to stay actioned for the edit-between-hides case:
SELECT public.set_campground_review_hidden('<review_id>'::uuid, false, NULL);
UPDATE public.campground_review_flags
SET status = 'actioned'
WHERE review_id = '<review_id>'::uuid
  AND reporter_id = '<guest_reporter_id>'::uuid
  AND source = 'report'
  AND status = 'open';
-- force R back to actioned (simulates main unhide that did not reopen)

-- t2: guest edits body → edited_at set (author JWT or trusted UPDATE in probe)
RESET ROLE;
UPDATE public.campground_reviews
SET body = 'edited after first hide',
    edited_at = now(),
    updated_at = now()
WHERE id = '<review_id>'::uuid;

-- t3: owner hide again, then unhide
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<park_owner_id>', 'role', 'authenticated')::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<park_owner_id>', true);
SELECT public.set_campground_review_hidden('<review_id>'::uuid, true, 'temp hide 2');
SELECT public.set_campground_review_hidden('<review_id>'::uuid, false, NULL);

SELECT status FROM public.campground_review_flags
WHERE review_id = '<review_id>'::uuid
  AND reporter_id = '<guest_reporter_id>'::uuid
  AND source = 'report';
-- expect still actioned (stale pre-edit report must NOT reopen)

ROLLBACK;
```

### 6c. Elevated unhide dismisses reports — no later owner reopen (#119)

Tip `20261206041908`: support-admin unhide sets actioned `source=report` →
`dismissed`. A later owner hide→unhide must not reopen those rows.

```sql
BEGIN;

-- Placeholders: <review_id> <guest_reporter_id> <park_owner_id> <support_admin_id>
-- Preconditions: guest report open; park owner can hide; admin is support_admin.

-- Owner (or admin) hide → guest report actioned
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<park_owner_id>', 'role', 'authenticated')::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<park_owner_id>', true);
SELECT public.set_campground_review_hidden('<review_id>'::uuid, true, 'owner hide');

SELECT status FROM public.campground_review_flags
WHERE review_id = '<review_id>'::uuid
  AND reporter_id = '<guest_reporter_id>'::uuid
  AND source = 'report';
-- expect actioned

-- Support-admin unhide → report dismissed (not left actioned)
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<support_admin_id>', 'role', 'authenticated')::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<support_admin_id>', true);
SELECT public.set_campground_review_hidden('<review_id>'::uuid, false, NULL);

SELECT status FROM public.campground_review_flags
WHERE review_id = '<review_id>'::uuid
  AND reporter_id = '<guest_reporter_id>'::uuid
  AND source = 'report';
-- expect dismissed

-- Later owner hide → unhide must NOT reopen the admin-judged report
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<park_owner_id>', 'role', 'authenticated')::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<park_owner_id>', true);
SELECT public.set_campground_review_hidden('<review_id>'::uuid, true, 'owner hide again');
SELECT public.set_campground_review_hidden('<review_id>'::uuid, false, NULL);

SELECT status FROM public.campground_review_flags
WHERE review_id = '<review_id>'::uuid
  AND reporter_id = '<guest_reporter_id>'::uuid
  AND source = 'report';
-- expect still dismissed (not open)

ROLLBACK;
```

### 6d. Owner’s own `source=report` → hide → unhide (#120 probe / #119 body)

```sql
BEGIN;

-- Placeholders: <review_id> <park_owner_id> <guest_reporter_id>
-- Preconditions: owner filed source=report (is_owner_flag true); guest also reported.

SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<park_owner_id>', 'role', 'authenticated')::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<park_owner_id>', true);
SELECT public.set_campground_review_hidden('<review_id>'::uuid, true, 'Spam');
SELECT public.set_campground_review_hidden('<review_id>'::uuid, false, NULL);

SELECT f.reporter_id, f.source, f.status
FROM public.campground_review_flags AS f
WHERE f.review_id = '<review_id>'::uuid
  AND f.source = 'report'
ORDER BY f.reporter_id;
-- expect: park_owner_id report → dismissed (own report not reopened)
-- expect: guest_reporter_id report → open (when post-edit scope allows; else actioned)

SELECT f.source, f.status
FROM public.campground_review_flags AS f
WHERE f.review_id = '<review_id>'::uuid
  AND f.source = 'owner_hide_audit'
ORDER BY f.created_at DESC
LIMIT 1;
-- expect: dismissed

ROLLBACK;
```

### 6e. Second hide → unhide cycle (append audits; one report row) (#120 probe / #119 body)

```sql
BEGIN;

-- Placeholders: <review_id> <guest_reporter_id> <park_owner_id>
-- Preconditions: guest source=report exists (partial unique).

SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<park_owner_id>', 'role', 'authenticated')::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<park_owner_id>', true);

SELECT public.set_campground_review_hidden('<review_id>'::uuid, true, 'cycle 1');
SELECT public.set_campground_review_hidden('<review_id>'::uuid, false, NULL);
SELECT public.set_campground_review_hidden('<review_id>'::uuid, true, 'cycle 2');
SELECT public.set_campground_review_hidden('<review_id>'::uuid, false, NULL);

SELECT COUNT(*) FILTER (WHERE source = 'report' AND reporter_id = '<guest_reporter_id>'::uuid) AS report_rows,
       COUNT(*) FILTER (WHERE source = 'owner_hide_audit') AS audit_rows
FROM public.campground_review_flags
WHERE review_id = '<review_id>'::uuid;
-- expect: report_rows = 1 (partial unique); audit_rows >= 2 (append across cycles)

ROLLBACK;
```

### 6f. Role-at-hide column (#103d)

Tip: `20261206043719` (+ `20261206044307` review_fix). `hidden_by_role` is `owner`
(non-elevated park-owner path) or `elevated` (`is_support_admin` / `v_caller_elevated`).
Durable vs demotion/delete of `hidden_by`. Pre-#103d hides stay NULL (no backfill).
Dual-role (admin + park owner) is out of product scope; stamp remains via
`is_support_admin` as-is.

**Open queue:** only owner hide appends `owner_hide_audit`, so the open queue can
show `hidden_by_role=owner`. Elevated hide actions open flags and does **not** open
an audit → review leaves the open queue (0 rows). “Hidden by support” is for
NULL-safe labeling / future surfaces, not reachable on this queue today.
Fill placeholders; `ROLLBACK`.

```sql
BEGIN;

-- Placeholders: <review_id> <park_owner_id> <support_admin_id>
-- Optional: open guest report so owner hide surfaces on the queue.

-- Column privilege: no anon/authenticated SELECT on hidden_by_role
SELECT has_column_privilege('anon', 'public.campground_reviews', 'hidden_by_role', 'SELECT'),
       has_column_privilege('authenticated', 'public.campground_reviews', 'hidden_by_role', 'SELECT');
-- expect false, false

-- Owner hide → owner on the row
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<park_owner_id>', 'role', 'authenticated')::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<park_owner_id>', true);
SELECT public.set_campground_review_hidden('<review_id>'::uuid, true, 'owner hide');

SELECT hidden_by_role FROM public.campground_reviews
WHERE id = '<review_id>'::uuid;
-- expect owner

-- Queue RPC requires support admin (42501 for park owner) — still expect role=owner
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<support_admin_id>', 'role', 'authenticated')::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<support_admin_id>', true);
SELECT hidden_by_role
FROM public.list_open_flagged_campground_reviews(50)
WHERE review_id = '<review_id>'::uuid;
-- expect owner (open owner_hide_audit keeps the review on the queue)

-- Owner unhide (not elevated — elevated dismisses instead of reopen)
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<park_owner_id>', 'role', 'authenticated')::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<park_owner_id>', true);
SELECT public.set_campground_review_hidden('<review_id>'::uuid, false, NULL);
SELECT hidden_by_role FROM public.campground_reviews
WHERE id = '<review_id>'::uuid;
-- expect NULL

-- Re-hide as owner for freeze / idempotent re-hide regressions
SELECT public.set_campground_review_hidden('<review_id>'::uuid, true, 'owner hide 2');
SELECT hidden_by_role FROM public.campground_reviews
WHERE id = '<review_id>'::uuid;
-- expect owner

-- Freeze / grant: authenticated has no UPDATE on hidden_by_role (REVOKE ALL in
-- 20261206044307). Privilege denial is the first line of defence; the trigger
-- freeze is defence-in-depth behind the missing grant and is not exercised from
-- the SQL editor when session_user is a trusted writer.
SAVEPOINT freeze_probe;
SET LOCAL ROLE authenticated;
UPDATE public.campground_reviews
SET hidden_by_role = 'elevated'
WHERE id = '<review_id>'::uuid;
-- expect ERROR 42501 (permission denied for table/column)
ROLLBACK TO SAVEPOINT freeze_probe;
RESET ROLE;
SELECT hidden_by_role FROM public.campground_reviews
WHERE id = '<review_id>'::uuid;
-- expect owner

-- Idempotent re-hide: already-hidden owner stamp stays owner under support-admin hide
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<support_admin_id>', 'role', 'authenticated')::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<support_admin_id>', true);
SELECT public.set_campground_review_hidden('<review_id>'::uuid, true, 'support re-hide');
SELECT hidden_by_role FROM public.campground_reviews
WHERE id = '<review_id>'::uuid;
-- expect owner (early RETURN when already hidden)

-- Elevated unhide clears role
SELECT public.set_campground_review_hidden('<review_id>'::uuid, false, NULL);
SELECT hidden_by_role FROM public.campground_reviews
WHERE id = '<review_id>'::uuid;
-- expect NULL

-- Elevated hide → elevated on the row; open queue has 0 rows for this review
-- Optional: ensure at least one open report so hide has work to do, then:
SELECT public.set_campground_review_hidden('<review_id>'::uuid, true, 'support hide');

SELECT hidden_by_role FROM public.campground_reviews
WHERE id = '<review_id>'::uuid;
-- expect elevated

SELECT COUNT(*)::integer AS open_queue_rows
FROM public.list_open_flagged_campground_reviews(50)
WHERE review_id = '<review_id>'::uuid;
-- expect 0 (no owner_hide_audit; open flags were actioned)

SELECT public.set_campground_review_hidden('<review_id>'::uuid, false, NULL);
SELECT hidden_by_role FROM public.campground_reviews
WHERE id = '<review_id>'::uuid;
-- expect NULL

ROLLBACK;
```

### 6g. Strict role-on-hide + demoted-admin unhide (#103 leftovers from #123 / #124)

Tip: `#124` review_fix (after `20261206045926`). CHECK requires
`hidden_by_role IN ('owner','elevated')` whenever `hidden_at IS NOT NULL`
(fail-closed elevated backfill for any remaining NULL roles). Non-elevated
unhide refuses when `hidden_by_role IS DISTINCT FROM 'owner'` (DETAIL
`cannot_unhide_elevated_hide`), even if `hidden_by` matches the caller.
Other-hider refuses with `cannot_unhide_others_hide`. Unhide stays **uid-based**
(V1): only the same person who hid may unhide an owner stamp — not any current
park owner. `campground_reviews_moderation_caps.can_unhide` (via
`_campy_owner_unhide_allowed`) uses the same rule. Dual-role owner+admin is
out of product scope; demoted-admin unhide is still in scope — simulate the
stamp with a trusted rewrite after an owner hide.

```sql
BEGIN;

-- Placeholders: <review_id> <park_owner_id> <support_admin_id>

-- Strict CHECK: hide without a role must fail
SAVEPOINT chk_probe;
UPDATE public.campground_reviews
SET
  hidden_at = now(),
  hidden_by = '<park_owner_id>'::uuid,
  hidden_reason = 'no role',
  hidden_by_role = NULL
WHERE id = '<review_id>'::uuid;
-- expect ERROR 23514 (campground_reviews_hidden_audit_chk)
ROLLBACK TO SAVEPOINT chk_probe;

-- Owner hide → stamped owner; can_unhide true for that owner
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<park_owner_id>', 'role', 'authenticated')::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<park_owner_id>', true);
SELECT public.set_campground_review_hidden('<review_id>'::uuid, true, 'owner hide');

SELECT hidden_by_role FROM public.campground_reviews
WHERE id = '<review_id>'::uuid;
-- expect owner

SELECT review_id, can_unhide
FROM public.campground_reviews_moderation_caps(ARRAY['<review_id>'::uuid]);
-- expect can_unhide = true

-- Simulate demoted-admin: same hider uid, stamp elevated (trusted rewrite).
-- Requires trusted session_user so the trigger does not freeze hidden_by_role
-- (see freeze note in §6f); non-trusted sessions keep owner silently.
UPDATE public.campground_reviews
SET hidden_by_role = 'elevated'
WHERE id = '<review_id>'::uuid;

SELECT hidden_by_role FROM public.campground_reviews
WHERE id = '<review_id>'::uuid;
-- expect elevated (requires trusted session_user; see freeze note in §6f)

SELECT review_id, can_unhide
FROM public.campground_reviews_moderation_caps(ARRAY['<review_id>'::uuid]);
-- expect can_unhide = false (owner JWT, elevated stamp)

SAVEPOINT demoted_unhide;
SELECT public.set_campground_review_hidden('<review_id>'::uuid, false, NULL);
-- expect ERROR 42501 DETAIL cannot_unhide_elevated_hide
ROLLBACK TO SAVEPOINT demoted_unhide;

-- Support admin may still unhide elevated stamp
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<support_admin_id>', 'role', 'authenticated')::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<support_admin_id>', true);
SELECT public.set_campground_review_hidden('<review_id>'::uuid, false, NULL);

SELECT hidden_at, hidden_by_role FROM public.campground_reviews
WHERE id = '<review_id>'::uuid;
-- expect NULL, NULL

ROLLBACK;
```

### 6h. Owner re-hide after elevated approve (Hugo L2.4a / #103)

Tip: moderation caps review_fix `20261206203239` (+ tip `202628`; dismiss
`055211`; hide `054921`; privilege `054514`). Support-admin **elevated unhide**
and **`dismiss_campground_review_flags` when visible** (`hidden_at IS NULL`)
stamp `elevated_unhide_at`. While non-NULL, park-owner hide raises `42501`
DETAIL `cannot_hide_elevated_unhide` → `DB_REVIEW_CANNOT_HIDE_ELEVATED_UNHIDE`
(gate via shared `_campy_owner_hide_blocked`, same as pre-signal). UI
pre-signal: `campground_reviews_moderation_caps` → `canHide` / `canUnhide`
(single 51-cap; legacy `can_hide` / `can_unhide` DROPped). Stamp is
**permanent until guest edit**, **survives ownership transfer**, **no TTL**
(Hugo confirmed). Elevated hide **clears** the stamp. Dismiss on a hidden row
dismisses flags only (no stamp). "Edit" = any distinct rating/body after
normalize. `REVOKE ALL` on the column. Dual-role owner+admin out of product
scope.

**SQL Editor / MCP** (below): stamp paths + owner block + elevated hide clears.
Guest-edit clear **cannot** be proven here (`session_user=postgres` trusted
writer; same trap as §7h). Use the **self-contained §7k JWT** steps below
(do not depend on the SQL txn — it ends in `ROLLBACK`).

```sql
BEGIN;

-- Placeholders: <review_id> <park_owner_id> <support_admin_id>

-- Owner hide → elevated unhide stamps elevated_unhide_at
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<park_owner_id>', 'role', 'authenticated')::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<park_owner_id>', true);
SELECT public.set_campground_review_hidden('<review_id>'::uuid, true, 'owner hide');

SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<support_admin_id>', 'role', 'authenticated')::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<support_admin_id>', true);
SELECT public.set_campground_review_hidden('<review_id>'::uuid, false, NULL);

SELECT elevated_unhide_at IS NOT NULL AS stamped
FROM public.campground_reviews
WHERE id = '<review_id>'::uuid;
-- expect true

-- Owner re-hide blocked while stamp in force
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<park_owner_id>', 'role', 'authenticated')::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<park_owner_id>', true);

SELECT review_id, can_hide, can_unhide
FROM public.campground_reviews_moderation_caps(ARRAY['<review_id>'::uuid]);
-- expect can_hide = false, can_unhide = false (visible + stamp)

SAVEPOINT owner_rehide_blocked;
SELECT public.set_campground_review_hidden(
  '<review_id>'::uuid, true, 'try again'
);
-- expect ERROR 42501 DETAIL cannot_hide_elevated_unhide
ROLLBACK TO SAVEPOINT owner_rehide_blocked;

-- Support admin hide clears the stamp (reverses keep-visible approval)
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '<support_admin_id>', 'role', 'authenticated')::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<support_admin_id>', true);
SELECT public.set_campground_review_hidden(
  '<review_id>'::uuid, true, 'admin hide'
);
SELECT hidden_by_role, elevated_unhide_at IS NULL AS stamp_cleared
FROM public.campground_reviews
WHERE id = '<review_id>'::uuid;
-- expect elevated, true

SELECT public.set_campground_review_hidden('<review_id>'::uuid, false, NULL);
-- elevated unhide stamps again

-- Prove dismiss stamps while visible: clear first (trusted writer +
-- moderate GUC inside ROLLBACK), then dismiss must set a new stamp.
SELECT set_config('campy.review_moderate', '1', true);
UPDATE public.campground_reviews
SET elevated_unhide_at = NULL
WHERE id = '<review_id>'::uuid;
SELECT set_config('campy.review_moderate', '', true);
SELECT elevated_unhide_at IS NULL AS cleared_before_dismiss
FROM public.campground_reviews
WHERE id = '<review_id>'::uuid;
-- expect true

SELECT public.dismiss_campground_review_flags('<review_id>'::uuid);
SELECT elevated_unhide_at IS NOT NULL AS dismiss_stamped
FROM public.campground_reviews
WHERE id = '<review_id>'::uuid;
-- expect true (dismiss wrote the stamp; not leftover from unhide)

-- Dismiss on a hidden row: flags dismissed, stamp NOT set
SELECT public.set_campground_review_hidden(
  '<review_id>'::uuid, true, 'admin hide again'
);
-- elevated hide clears stamp
SELECT public.dismiss_campground_review_flags('<review_id>'::uuid);
SELECT elevated_unhide_at IS NULL AS no_stamp_while_hidden
FROM public.campground_reviews
WHERE id = '<review_id>'::uuid;
-- expect true

-- Column privilege (after 054514)
SELECT has_column_privilege('anon', 'public.campground_reviews', 'elevated_unhide_at', 'SELECT'),
       has_column_privilege('authenticated', 'public.campground_reviews', 'elevated_unhide_at', 'SELECT'),
       has_column_privilege('authenticated', 'public.campground_reviews', 'elevated_unhide_at', 'UPDATE');
-- expect false, false, false

ROLLBACK;
```

**§6h guest-edit clear + owner re-hide (self-contained PostgREST / §7k JWT):**

Do **not** rely on the SQL half (it `ROLLBACK`s). Two separate runs:

**A — elevated unhide path (hidden → admin restore):**

1. Park-owner JWT: `rpc/set_campground_review_hidden` hide.
2. Support-admin JWT: `rpc/set_campground_review_hidden` unhide (not dismiss).
3. Assert `elevated_unhide_at IS NOT NULL`.
4. Park-owner JWT hide → expect `42501` / `cannot_hide_elevated_unhide`.
5. Capture `edited_at` before.
6. Author JWT: `PATCH` distinct body/rating.
7. Expect: `elevated_unhide_at IS NULL` and `edited_at > <before>` (or set when before was NULL).
8. Park-owner JWT hide → success; `hidden_by_role = owner`.

**B — dismiss-on-visible path (start public):**

1. Ensure review is visible (`hidden_at IS NULL`); do **not** owner-hide first.
2. Support-admin JWT: `rpc/dismiss_campground_review_flags`.
3. Assert `elevated_unhide_at IS NOT NULL`.
4–8. Same refuse → guest edit → owner hide as run A.

UI pre-signal + shared gates: tip `20261206203239` (`campground_reviews_moderation_caps` + `_campy_owner_hide_blocked` / `_campy_owner_unhide_allowed`; legacy can_hide/can_unhide DROPped).

## 7. Owner public reply (#103 L2.5 / #118)

Migrations: `20261206031901` → `20261206032815` → `20261206033538` → `20261206034513` → `20261206034828`.

| Actor | `set_campground_review_owner_reply` | Direct `UPDATE owner_reply` | Sees reply in `list_public_*` |
| --- | --- | --- | --- |
| **anon** | no | no | yes (public cols) |
| **auth guest / review author** | no (`42501`) | frozen (no GUC) | yes when public |
| **park owner** | yes (own parks; `booking_confirmed`) | frozen without GUC | yes when public |
| **admin / platform_admin** | no for V1 (`42501`; reply-as-park deferred) | frozen without GUC | yes when public |

Self-contained fixture (DISABLE TRIGGER → insert → ENABLE → probe → `ROLLBACK`).
Fill placeholders from a local park/site/owner/guest (do not commit real account IDs).

```sql
BEGIN;

-- Placeholders (local only — never commit real profile/campground UUIDs):
-- <campground_id> <park_owner_id> <site_id> <review_author_id> <unrelated_user_id>

ALTER TABLE public.bookings DISABLE TRIGGER USER;
ALTER TABLE public.campground_reviews DISABLE TRIGGER USER;

INSERT INTO public.bookings (
  id, user_id, site_id, check_in, check_out, total_price, status_id, guest_count
) VALUES
  (
    'a1111111-1111-4111-8111-111111111111',
    '<review_author_id>',
    '<site_id>',
    '2024-06-01', '2024-06-04', 120, 2, 2
  ),
  (
    'a2222222-2222-4222-8222-222222222222',
    '<review_author_id>',
    '<site_id>',
    '2024-07-01', '2024-07-04', 120, 3, 2
  );

INSERT INTO public.campground_reviews (
  id, booking_id, user_id, campground_id, rating, body,
  author_display_name, booking_confirmed, created_at, updated_at
) VALUES
  (
    'b1111111-1111-4111-8111-111111111111',
    'a1111111-1111-4111-8111-111111111111',
    '<review_author_id>',
    '<campground_id>',
    5, 'Nice stay', 'Alex', true, now(), now()
  ),
  (
    'b2222222-2222-4222-8222-222222222222',
    'a2222222-2222-4222-8222-222222222222',
    '<review_author_id>',
    '<campground_id>',
    4, 'Cancelled stay review', 'Alex', false, now(), now()
  );

ALTER TABLE public.bookings ENABLE TRIGGER USER;
ALTER TABLE public.campground_reviews ENABLE TRIGGER USER;

-- 7a. Non-owner JWT → 42501
SELECT set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', '<unrelated_user_id>',
    'role', 'authenticated'
  )::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<unrelated_user_id>', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
DO $$
BEGIN
  PERFORM public.set_campground_review_owner_reply(
    'b1111111-1111-4111-8111-111111111111'::uuid,
    'Nope'
  );
  RAISE EXCEPTION 'expected 42501';
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE '7a ok: %', SQLERRM;
END $$;

-- 7b. Direct UPDATE without GUC: grant denial first (no UPDATE on owner_reply*).
-- session_user=postgres stays a trusted writer even after SET ROLE, so the
-- trigger freeze branch is not exercised here — use §7k PostgREST JWT probe.
SAVEPOINT freeze_7b;
SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', '<review_author_id>',
    'role', 'authenticated'
  )::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<review_author_id>', true);
UPDATE public.campground_reviews
SET owner_reply = 'should not stick', owner_replied_at = now()
WHERE id = 'b1111111-1111-4111-8111-111111111111'::uuid;
-- expect ERROR 42501 (permission denied for table/column)
ROLLBACK TO SAVEPOINT freeze_7b;
RESET ROLE;

-- 7c. Park-owner JWT: set / clear; pair CHECK; same text keeps replied_at
SELECT set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', '<park_owner_id>',
    'role', 'authenticated'
  )::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<park_owner_id>', true);
SELECT * FROM public.set_campground_review_owner_reply(
  'b1111111-1111-4111-8111-111111111111'::uuid,
  'Thanks for staying!'
);
-- expect (id, campground_id); owner_reply set; owner_replied_by = owner

SELECT owner_replied_at AS first_at
FROM public.campground_reviews
WHERE id = 'b1111111-1111-4111-8111-111111111111'::uuid;

SELECT * FROM public.set_campground_review_owner_reply(
  'b1111111-1111-4111-8111-111111111111'::uuid,
  'Thanks for staying!'
);
-- same text → owner_replied_at unchanged (trigger keeps OLD when text equal)

SELECT * FROM public.set_campground_review_owner_reply(
  'b1111111-1111-4111-8111-111111111111'::uuid,
  NULL
);
-- owner_reply / owner_replied_at / owner_replied_by NULL

-- 7d. Hide path cannot change owner_reply
SELECT public.set_campground_review_owner_reply(
  'b1111111-1111-4111-8111-111111111111'::uuid,
  'Park says hi'
);
SELECT public.set_campground_review_hidden(
  'b1111111-1111-4111-8111-111111111111'::uuid,
  true,
  'temp'
);
SELECT owner_reply, hidden_at IS NOT NULL AS hidden
FROM public.campground_reviews
WHERE id = 'b1111111-1111-4111-8111-111111111111'::uuid;
-- expect owner_reply still 'Park says hi', hidden true

SELECT public.set_campground_review_hidden(
  'b1111111-1111-4111-8111-111111111111'::uuid,
  false,
  NULL
);

-- 7e. Cancelled booking (booking_confirmed=false) → U0005 not_confirmed
DO $$
DECLARE
  v_detail text;
BEGIN
  BEGIN
    PERFORM public.set_campground_review_owner_reply(
      'b2222222-2222-4222-8222-222222222222'::uuid,
      'x'
    );
    RAISE EXCEPTION 'expected U0005 not_confirmed';
  EXCEPTION
    WHEN SQLSTATE 'U0005' THEN
      GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
      IF v_detail IS DISTINCT FROM 'not_confirmed' THEN
        RAISE EXCEPTION '7e unexpected detail: %', v_detail;
      END IF;
      RAISE NOTICE '7e ok detail=%', v_detail;
  END;
END $$;

-- 7f. NBSP / ZWSP-only → NULL; keep ZWJ emoji; strip ZWSP from mixed text
SELECT * FROM public.set_campground_review_owner_reply(
  'b1111111-1111-4111-8111-111111111111'::uuid,
  U&'\00A0\00A0'
);
SELECT owner_reply IS NULL AS nbsp_cleared
FROM public.campground_reviews
WHERE id = 'b1111111-1111-4111-8111-111111111111'::uuid;
-- expect nbsp_cleared true

SELECT * FROM public.set_campground_review_owner_reply(
  'b1111111-1111-4111-8111-111111111111'::uuid,
  U&'\200B\2060\FEFF'
);
SELECT owner_reply IS NULL AS zwsp_cleared
FROM public.campground_reviews
WHERE id = 'b1111111-1111-4111-8111-111111111111'::uuid;
-- expect zwsp_cleared true

SELECT * FROM public.set_campground_review_owner_reply(
  'b1111111-1111-4111-8111-111111111111'::uuid,
  U&'\1F468\200D\1F469\200D\1F467 Thanks!'
);
SELECT owner_reply LIKE U&'%\200D%' AS zwj_kept,
       owner_reply LIKE '%Thanks!' AS text_ok
FROM public.campground_reviews
WHERE id = 'b1111111-1111-4111-8111-111111111111'::uuid;
-- expect zwj_kept true, text_ok true

-- ZWJ/ZWNJ-only → NULL (visibility test; no invisible public reply)
SELECT * FROM public.set_campground_review_owner_reply(
  'b1111111-1111-4111-8111-111111111111'::uuid,
  U&'\200D'
);
SELECT owner_reply IS NULL AS zwj_only_cleared
FROM public.campground_reviews
WHERE id = 'b1111111-1111-4111-8111-111111111111'::uuid;
-- expect zwj_only_cleared true

SELECT * FROM public.set_campground_review_owner_reply(
  'b1111111-1111-4111-8111-111111111111'::uuid,
  U&'Hi\200B guest'
);
SELECT owner_reply
FROM public.campground_reviews
WHERE id = 'b1111111-1111-4111-8111-111111111111'::uuid;
-- expect 'Hi guest'

-- 7g. list_public as anon returns reply cols; hidden review not listed
SELECT public.set_campground_review_hidden(
  'b1111111-1111-4111-8111-111111111111'::uuid,
  true,
  'hide for list'
);
SET LOCAL ROLE anon;
RESET request.jwt.claims;
SELECT id, owner_reply, owner_replied_at
FROM public.list_public_campground_reviews(
  '<campground_id>'::uuid,
  50,
  NULL,
  NULL
)
WHERE id = 'b1111111-1111-4111-8111-111111111111'::uuid;
-- expect 0 rows (hidden)

RESET ROLE;
SELECT set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', '<park_owner_id>',
    'role', 'authenticated'
  )::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<park_owner_id>', true);
SELECT public.set_campground_review_hidden(
  'b1111111-1111-4111-8111-111111111111'::uuid,
  false,
  NULL
);
SET LOCAL ROLE anon;
RESET request.jwt.claims;
SELECT id, owner_reply
FROM public.list_public_campground_reviews(
  '<campground_id>'::uuid,
  50,
  NULL,
  NULL
)
WHERE id = 'b1111111-1111-4111-8111-111111111111'::uuid;
-- expect one row with owner_reply 'Hi guest'

-- 7h. Author edit still sets edited_at; owner_reply unchanged
-- SQL Editor / MCP: session_user=postgres → trusted writer → edited_at is NOT
-- stamped even with SET LOCAL ROLE authenticated. Exercise via §7k JWT.
SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', '<review_author_id>',
    'role', 'authenticated'
  )::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<review_author_id>', true);
UPDATE public.campground_reviews
SET body = 'Nice stay (edited)', rating = 4
WHERE id = 'b1111111-1111-4111-8111-111111111111'::uuid;
SELECT
  body,
  owner_reply,
  edited_at IS NOT NULL AS edited,
  edited_at > owner_replied_at AS edited_after_reply
FROM public.campground_reviews
WHERE id = 'b1111111-1111-4111-8111-111111111111'::uuid;
-- Under postgres session_user: body may update; edited_at stays NULL because
-- _campy_is_trusted_profile_writer() is true (trusted-writer path skips stamp).
-- Real JWT (§7k): edited_at set; owner_reply still 'Hi guest'; edited_after_reply true
RESET ROLE;

-- 7i. Soft-deleted author: park owner can still reply (U0001 skipped on owner_reply path)
RESET ROLE;
UPDATE public.profiles
SET deleted_at = now()
WHERE id = '<review_author_id>'::uuid;
SELECT set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', '<park_owner_id>',
    'role', 'authenticated'
  )::text,
  true
);
SELECT set_config('request.jwt.claim.sub', '<park_owner_id>', true);
SELECT * FROM public.set_campground_review_owner_reply(
  'b1111111-1111-4111-8111-111111111111'::uuid,
  'Still ok after author soft-delete'
);
-- expect success
UPDATE public.profiles
SET deleted_at = NULL
WHERE id = '<review_author_id>'::uuid;

-- 7j. owner_replied_by may be NULL while reply set (SET NULL / pair CHECK)
RESET ROLE;
UPDATE public.campground_reviews
SET owner_replied_by = NULL
WHERE id = 'b1111111-1111-4111-8111-111111111111'::uuid;
-- expect OK (pair CHECK only couples reply ↔ replied_at)

ROLLBACK;
```

**Live results (2026-12-05 evening America/Tijuana, project DB):** service-SQL DO block covered RPC paths 7a/7c–7g/7i–7j (`PROBE_ROLLBACK_OK`; fixture rolled back). After `20261206034513`/`20261206034828`: ZWJ kept with visible text; ZWSP-only and ZWJ/ZWNJ-only → NULL.

### 7k. Real-user JWT trigger branches (PostgREST)

`session_user=postgres` (MCP / SQL Editor) is always a trusted writer
(`_campy_is_trusted_profile_writer`), so `SET LOCAL ROLE authenticated` still
skips freeze / `edited_at` / soft-delete **edit** `U0001`. Exercise those under
PostgREST with fixture Auth JWTs.

**Live safety:** Prefer local supabase (or another **true** disposable DB) for
any DDL (temp `GRANT` / `DISABLE TRIGGER`). Against a shared/live URL the script
refuses those unless `PROBE_I_KNOW_THIS_IS_DISPOSABLE=1` — that env is an
operator bypass, **not** a claim the target is disposable, and must **not** be
the default for Campy project runs. **Guarded live** (granular temp GRANT only +
ack) is allowed only with **explicit owner approval** for a named one-off (see
7b freeze evidence below). Default live runs use existing column privileges only
(7b grant denial, 7h with trigger on, soft-delete edit). Fixture insert may use
`session_replication_role=replica` (**user + FK triggers skipped for that txn
only** — not table-level DISABLE); never `DISABLE TRIGGER USER` on `bookings` /
write triggers on live. Before insert, the script fails early on overlapping
pending/confirmed bookings for `PROBE_SITE_ID` (defaults to a far-past stay;
override with `PROBE_CHECK_IN` / `PROBE_CHECK_OUT`). Refuses parks with NULL
`owner_id`. Park `owner_id` is restored via REST first; cleanup is per-step with
recovery SQL on failure. Author JWT `PATCH` uses
`Prefer: return=minimal,count=exact` (not bare `return=representation`):
`authenticated` lacks column **SELECT** on `user_id` / `booking_id` /
`owner_replied_by` / `hidden_by_role` / etc., so PostgREST `RETURNING *` fails
with `42501`. Freeze / disabled-trigger / 7h-enabled steps require HTTP 204 and
`Content-Range` total `/1` so a zero-row RLS miss cannot PASS. Row checks use a
service-role `GET` (bypasses grants/RLS). Freeze asserts `owner_reply` **and**
`owner_replied_at` unchanged vs pre-PATCH.

Operator script: `scripts/probe-owner-reply-jwt.py`

```bash
# Required env (script exits before Auth/owner mutations if any missing):
#   NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY,
#   SUPABASE_SERVICE_ROLE_KEY, DATABASE_URL,
#   PROBE_CAMPGROUND_ID, PROBE_SITE_ID
# Optional stay YYYY-MM-DD (default far past: 1990-01-01 / 1990-01-04):
#   PROBE_CHECK_IN, PROBE_CHECK_OUT  # must satisfy check_out > check_in and
#                                   # check_out <= today (validated before mutations)
pip install 'psycopg[binary]'
python3 scripts/probe-owner-reply-jwt.py
# Optional DDL (localhost / 127.0.0.1 only, or PROBE_I_KNOW_THIS_IS_DISPOSABLE=1):
#   PROBE_TEMP_GRANT_OWNER_REPLY=1   # prints REVOKE SQL, then GRANT, then REVOKE
#   PROBE_ALLOW_DISABLE_TRIGGER=1    # 7h-disabled control; skipped on shared live
```

| Step | Call (author JWT unless noted) | Expect |
| --- | --- | --- |
| **7b grant** | `PATCH /campground_reviews?id=eq.<id>` `{owner_reply:"…"}` (`return=minimal`) | **42501** (no UPDATE grant); reply unchanged |
| **7b freeze** | Same after temp `GRANT UPDATE (owner_reply, owner_replied_at)` (local/true disposable preferred, **or** guarded live with explicit owner approval); `return=minimal,count=exact` | **204**; `Content-Range` `/1`; `owner_reply` **and** `owner_replied_at` unchanged vs pre-PATCH (trigger freeze); then `REVOKE` |
| **7h disabled** | `DISABLE TRIGGER trg_campground_reviews_before_write` then `PATCH` `{body,rating}` (local/disposable only; **SKIPPED** on shared live); `count=exact` | **204** + `/1`; body changes; `edited_at` stays NULL; reply unchanged; `ENABLE` after |
| **7h enabled** | `PATCH` `{body,rating}` with trigger on (`return=minimal,count=exact`) | **204** + `/1`; body/rating update; `edited_at` set; reply unchanged |
| **U0001 edit** | Soft-delete author profile; author `PATCH` body | **U0001**; clear `deleted_at` after |
| **RPC control** | Owner JWT `set_campground_review_owner_reply` | reply becomes expected text; `owner_replied_at` set |

**JWT live results (2026-12-05 evening America/Tijuana, operator re-run):**

Fixture: `SMOKE-Test Campground` + `SMOKE-S1`, stay `[1990-01-01, 1990-01-04)`.
Initial re-run: no temp GRANT / DISABLE TRIGGER. Re-ran on tip after
`return=minimal,count=exact` + `Content-Range` `/1` gate (`ba4afab`): 7h-enabled
PATCH returned **204** with `Content-Range: 0-0/1` (Preference-Applied
`return=minimal, count=exact`); `patch_ok_matched_one` PASS.

**7b trigger freeze (2026-12-05 late evening America/Tijuana) — Hugo-approved
one-off on shared Campy project:** operator re-run of
`scripts/probe-owner-reply-jwt.py` with `PROBE_TEMP_GRANT_OWNER_REPLY=1` +
`PROBE_I_KNOW_THIS_IS_DISPOSABLE=1` (ack = operator bypass, **not** “this DB is
disposable”). **Who approved:** Hugo. **Why:** local `supabase start` failed
(`DbSetupError` during DB schema init); app still in-dev / no real users, so a
short granular GRANT window on the shared project was acceptable. **Not**
production traffic — do **not** treat as live-ack-by-default. Same
fixture/stay; `allow_disable_trigger=False`. Granular temp
`GRANT UPDATE (owner_reply, owner_replied_at)` only — never `ALL TABLES`.
Re-run with script gate asserting both columns unchanged vs pre-PATCH:
`7b_trigger_freeze` **PASS** (author JWT PATCH **204** + `Content-Range` `/1`;
`owner_reply` and `owner_replied_at` frozen). Script `REVOKE` immediately after;
park `owner_id` restored; fixture rows deleted.

**Code under test (live at re-run):** `main` tip
`6adf24b02818f698eb262df57c106f3ca73495f5` (merge of #130). Max applied
migration version on the project DB: `20261206060555`.

**Post-run privilege check** (manual after cleanup):

```sql
select column_name, privilege_type
from information_schema.column_privileges
where table_schema = 'public'
  and table_name = 'campground_reviews'
  and column_name in ('owner_reply', 'owner_replied_at')
  and grantee = 'authenticated'
order by column_name, privilege_type;
```

Result: `(owner_replied_at, SELECT)`, `(owner_reply, SELECT)` — no UPDATE.

| Expectation | Status |
| --- | --- |
| 7b grant denial (`42501`) via author JWT | **Verified** (PASS) |
| 7b trigger freeze (`owner_reply` + `owner_replied_at`) | **Verified** (PASS; Hugo-approved guarded-live one-off; both columns unchanged) |
| 7h with write trigger disabled | **SKIPPED** on shared live (`PROBE_ALLOW_DISABLE_TRIGGER` local/disposable only) |
| 7h `edited_at` stamp under real JWT | **Verified** (PASS; live `Content-Range: 0-0/1`) |
| Soft-deleted author edit → `U0001` | **Verified** (PASS) |
| Owner reply RPC control (owner JWT) | **Verified** (PASS) |

**Also deferred (#103):** notify review author when park replies; admin/platform_admin reply-as-park (show as Campy team vs park). Leave #103 open — Hugo ticks the JWT-probe checkbox when satisfied.


# Probe: park-media Storage + cover_photo (Phase C)

Migration: `20261125025950_park_media_storage.sql`

Campground gallery (#163 slice 1): `20261223011500_campground_gallery_slice1.sql` adds `campgrounds.photos`, `append_campground_photo` / `remove_campground_photo`, and includes gallery URLs in `private.park_media_referenced_url_paths`. Apply after merge; do not apply from the agent. SQL checks: `supabase/tests/campground_gallery.sql` (local/disposable DB only).

## Before apply

```sql
SELECT column_name FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'campgrounds' AND column_name = 'cover_photo';

SELECT id, public, file_size_limit, allowed_mime_types
FROM storage.buckets WHERE id = 'park-media';

SELECT policyname, cmd, roles
FROM pg_policies
WHERE schemaname = 'storage' AND tablename = 'objects'
  AND policyname LIKE 'park_media%';
```

Expect: no `cover_photo`, no bucket, no `park_media%` policies.

## After apply

1. `campgrounds.cover_photo` exists (nullable text).
2. `v_campgrounds` / `v_campgrounds_admin` expose `cover_photo`.
3. Bucket `park-media` is public, 5 MiB, jpeg/png/webp.
4. Policies: authenticated SELECT/INSERT/UPDATE/DELETE gated by `is_platform_admin()`
   (no public SELECT — public bucket CDN URLs do not need RLS; listing stays admin-only).
5. RPCs `append_site_photo` / `remove_site_photo` for atomic `sites.photos` updates
   (`20261125031029_park_media_review_followup.sql`).
6. `append_site_photo(uuid,uuid,text)` uses a fixed 12-photo cap
   (`20261125031840_park_media_append_cap.sql`); browser uploads to Storage, then
   Server Actions only commit URLs (no raised `serverActions.bodySizeLimit`).
7. Guest search RPCs return `cover_photo` (`20261125033936_search_rpc_cover_photo.sql`,
   [#57](https://github.com/hugocardin/campy/issues/57)) — no `enrichCampgroundCovers`.
   Run as `anon` so column grants are exercised; expect 0 mismatches vs `v_campgrounds`.

```sql
BEGIN;
SET LOCAL ROLE anon;

SELECT count(*) AS mismatches
FROM public.search_campgrounds(result_limit := 500) s
JOIN public.v_campgrounds v USING (id)
WHERE s.cover_photo IS DISTINCT FROM v.cover_photo;

SELECT count(*) AS mismatches
FROM public.search_campgrounds_near(49.28, -123.12, 200000, result_limit := 500) s
JOIN public.v_campgrounds v USING (id)
WHERE s.cover_photo IS DISTINCT FROM v.cover_photo;

ROLLBACK;
```

## Manual smoke

1. Platform admin → campground detail → upload cover → guest search card shows URL.
2. Platform admin → site detail → upload photos → guest campground detail site row / gallery shows them.
3. Non-admin authenticated user: Storage upload to `park-media` must fail (RLS).
4. Anon: public object URL still loads (no auth header).
5. Delete site / campground (no bookings): row gone; Storage under
   `{campgroundId}/sites/{siteId}/` or `{campgroundId}/` cleaned via `after()`
   (best-effort; campground must be inactive first).
6. Admin dashboard → “Sweep orphan media”: fail-closed; only objects older than
   24h and unreferenced are removed. Listing uses
   `list_orphan_park_media` (SQL over `storage.objects`; migrations
   `20261125181714` -> `181806` auth gate -> `182801` harden ->
   `20261125183305` keyset -> `20261125183759` exact cursor). Keyset pages
   auto-advance (cap ~5/click); a page that removes 0 still skips ahead via
   `next_after`. `scanned`/skipped are from page 0; a mid-sweep listing
   failure returns success with totals + `stoppedEarly`.

## Periodic cron (#57)

Same fail-closed path as the admin button (`executeOrphanParkMediaSweep` →
`list_orphan_park_media` + Storage remove), gated by `CRON_SECRET` then
service-role. Route: `GET|POST /api/cron/park-media-orphan-sweep`
(page budget `ORPHAN_CRON_MAX_PAGES` = 8 + `ORPHAN_CRON_DEADLINE_MS` = 40s
under `maxDuration` 60). Mid-sweep `stoppedEarly` → HTTP 503 (not green).

### Secrets / env

| Name | Where | Purpose |
| --- | --- | --- |
| `CRON_SECRET` | App host + (optional) GitHub Actions | Bearer token for the cron route. Required; unset → 401. |
| `NEXT_PUBLIC_SUPABASE_URL` | App host | Project URL passed to the listing RPC. |
| `SUPABASE_SERVICE_ROLE_KEY` | App host only | Service-role client for RPC + Storage remove. Never put in client or CI cron secrets beyond the app host. |
| `CAMPY_APP_URL` | GitHub Actions only | Deployed app origin (no trailing slash), e.g. `https://campy.example.com`. |

Generate `CRON_SECRET` with a long random string (`openssl rand -hex 32`).

### Enable (single primary schedule)

**Primary — Vercel Cron:** `vercel.json` schedules `15 12 * * *` (12:15 UTC
daily). Set `CRON_SECRET` in the Vercel project env — Vercel sends
`Authorization: Bearer <CRON_SECRET>` on GET. (Repo handles
`x-vercel-forwarded-for` elsewhere; treat Vercel as the intended host until
proven otherwise.)

**Backup — GitHub Actions:** `.github/workflows/park-media-orphan-cron.yml` is
`workflow_dispatch` **only** (no `schedule`) so it cannot double-fire with
Vercel. Add secrets `CAMPY_APP_URL` + `CRON_SECRET` to run manually. Job fails
on non-200 or payload `stoppedEarly`.

**Optional — Supabase Cron / pg_net:** Dashboard → Integrations → Cron, or:

```sql
-- Store the app URL + cron secret in Vault first, then:
select cron.schedule(
  'park-media-orphan-sweep',
  '15 12 * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'campy_app_url')
           || '/api/cron/park-media-orphan-sweep',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'campy_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 90000
  ) as request_id;
  $$
);
```

Do **not** put the service-role key in Vault for this job — the Next route
already holds it.

### Smoke

```bash
# Expect 401 without / with wrong secret:
curl -sS -o /dev/null -w "%{http_code}\n" \
  "$CAMPY_APP_URL/api/cron/park-media-orphan-sweep"

# Expect 200 JSON with scanned/removed/… (service-role + listing RPC applied live):
curl -sS -X POST \
  -H "Authorization: Bearer $CRON_SECRET" \
  "$CAMPY_APP_URL/api/cron/park-media-orphan-sweep"
```

Unit: `lib/cron-auth.test.ts` (Bearer gate). Loop math: existing
`lib/park-media-orphan-sweep.test.ts`. Manual admin button still works as a
one-shot smoke without cron secrets.

```sql
-- Probe listing RPC (service_role JWT claim; MCP/SQL editor has no JWT by default):
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT public.list_orphan_park_media(
  'https://<project-ref>.supabase.co',
  86400,
  1000,
  NULL  -- p_after keyset cursor
);

-- Grace below 3600 must fail (22023):
-- SELECT public.list_orphan_park_media('https://<project-ref>.supabase.co', 10, 1000, NULL);

-- Decoder parity with decodeURIComponent (truncated % -> NULL):
SELECT private.uri_percent_decode('abc%2') IS NULL AS truncated_pct;
SELECT private.uri_percent_decode('cg%2Fcover%2Fa.jpg') = 'cg/cover/a.jpg' AS decoded;
```

## Dashboard fallback (if Storage policies fail in SQL Editor)

If `CREATE POLICY … ON storage.objects` errors with ownership (`must be owner of table objects`):

1. Dashboard → **Storage** → New bucket `park-media` → Public.
2. Restrict MIME to `image/jpeg`, `image/png`, `image/webp`; size 5 MB.
3. Policies → add the four policies from the migration (SELECT public; INSERT/UPDATE/DELETE = `is_platform_admin()`).
4. Still apply the non-Storage parts of the migration (column + views + grants) via SQL Editor / MCP.

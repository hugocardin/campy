# Probe: automated search RPC sort-key smoke (#107)

Parked from #104 (A26). Manual probes + TS sort-key unit tests do not catch
missing columns, EXECUTE grants, or `security_invoker` RLS regressions (near
`guest_count_norm` shipped live with no CI signal).

Harness code landed in [#110](https://github.com/hugocardin/campy/pull/110).
This probe tracks **ops** so live CI can opt in.

## Harness

| Piece | Path |
| --- | --- |
| SQL | `supabase/tests/search_rpc_sort_smoke.sql` |
| Runner | `scripts/search-rpc-sort-smoke.sh` |
| Sync unit test | `lib/search-rpc-sort-smoke-sync.test.ts` (no DB) |

For each `CAMPGROUND_SORT_KEYS` entry, as **anon** and **authenticated**:

1. `search_campgrounds` / `search_campgrounds_near` (plain)
2. Same RPCs with filters: `guest_count=2`, `check_in`/`check_out` (+7/+9 days),
   `require_amps={30}`, `max_price=1000` (exercises `guest_count_norm` path)

Near origin is taken from an active `campgrounds.location` when present;
`radius_m` is **200000** (RPC clamp max). When an active catalog exists,
plain `list_n` / `near_n` must be **> 0**.

List + `sort_key='distance'` falls back to `'name'` inside the list RPC (by
design; app maps geo-off distance → name before calling).

## Dedicated smoke login (live Campy)

Do **not** put the `postgres` owner URL (or the app service-role key) in
`SEARCH_RPC_SMOKE_DATABASE_URL`.

**Status (2026-12-05 America/Tijuana):** live Campy already has LOGIN
`search_smoke` with:

- `NOINHERIT` on the role
- `GRANT anon, authenticated TO search_smoke WITH INHERIT FALSE`
- no direct `public` table grants on `search_smoke` itself

Session starts privilege-less; smoke SQL uses `SET LOCAL ROLE` into
`anon` / `authenticated`. Catalog/origin counts run under anon so
`expect_rows` matches guest visibility.

Password was **not** set by the agent (nothing to leak in chat/PR). Hugo
must set one before CI can connect:

```sql
-- Dashboard SQL / postgres — choose a strong password; do not commit it.
ALTER ROLE search_smoke PASSWORD '<rotate-me>';
```

If recreating from scratch (only if the role is missing):

```sql
-- Run once as postgres / dashboard SQL (not a migration).
-- Campy is on Postgres 17: WITH INHERIT FALSE + NOINHERIT.
CREATE ROLE search_smoke LOGIN NOINHERIT PASSWORD '<rotate-me>';
GRANT anon, authenticated TO search_smoke WITH INHERIT FALSE;
-- No table grants on search_smoke itself.
```

### Connection string (for the GitHub secret)

Use the **direct** DB host (not the pooler) so `SET ROLE` works reliably:

```text
postgresql://search_smoke:<password>@db.ccitrcywfpsowdzgovkt.supabase.co:5432/postgres
```

Repo → **Settings → Secrets and variables → Actions** → create
`SEARCH_RPC_SMOKE_DATABASE_URL` with that URL. Agents cannot set Actions
secrets (integration 403); this step is Hugo-only.

## How to run

```bash
# Against the dedicated smoke login (after password + secret, or local env)
DATABASE_URL='postgresql://search_smoke:…@db.…supabase.co:5432/postgres' \
  npm run test:search-rpc-smoke

# Or call the script directly (no npm)
DATABASE_URL='…' ./scripts/search-rpc-sort-smoke.sh

# Local stack (once migrations bootstrap an empty DB — out of scope for #107)
# Requires `supabase` on PATH (pinned); never uses unpinned `npx supabase`.
./scripts/search-rpc-sort-smoke.sh --reset
```

Key drift without a DB:

```bash
npx tsx --test lib/search-rpc-sort-smoke-sync.test.ts
```

## CI

Job `Search RPC sort-key smoke` in `.github/workflows/ci.yml`:

- Secret present → checkout + `psql` + `./scripts/search-rpc-sort-smoke.sh` (no `npm ci`).
- Secret absent → live steps **skipped** cleanly (`::notice`); job still
  succeeds. Sync coverage remains in the main `npm test` job.

Always-on without a DB: `lib/search-rpc-sort-smoke-sync.test.ts` in `npm test`.

## Issue status

Leave [#107](https://github.com/hugocardin/campy/issues/107) open until Hugo
sets `SEARCH_RPC_SMOKE_DATABASE_URL` (and confirms one green live smoke run).
Empty-DB `supabase db reset` bootstrap is explicitly out of scope.

## Why not pgTAP yet

Repo had no prior pgTAP pattern and no empty-DB bootstrap for
`supabase db reset`. Plain SQL + `psql` keeps the harness small and runnable
against hosted Postgres. Revisit pgTAP when local reset works.

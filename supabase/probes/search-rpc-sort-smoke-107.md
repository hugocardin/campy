# Probe: automated search RPC sort-key smoke (#107)

Parked from #104 (A26). Manual probes + TS sort-key unit tests do not catch
missing columns, EXECUTE grants, or `security_invoker` RLS regressions (near
`guest_count_norm` shipped live with no CI signal).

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

## Dedicated smoke login (CI secret)

Do **not** put the `postgres` owner URL (or the app service-role key) in
`SEARCH_RPC_SMOKE_DATABASE_URL`. Create a login that can only `SET ROLE` into
guest roles, **without inheriting** their privileges as the session role:

```sql
-- Run once as postgres / dashboard SQL (not a migration).
-- Campy is on Postgres 17: WITH INHERIT FALSE keeps search_smoke itself
-- privilege-less until SET ROLE; RESET ROLE returns to that no-op login.
-- (PG15 equivalent: CREATE ROLE search_smoke LOGIN NOINHERIT …)
CREATE ROLE search_smoke LOGIN PASSWORD '<rotate-me>';
GRANT anon, authenticated TO search_smoke WITH INHERIT FALSE;
-- No table grants on search_smoke itself.
```

Default `INHERIT` would let the session role use anon+authenticated privileges
without `SET ROLE` — avoid that. The smoke SQL computes catalog/origin under
`SET LOCAL ROLE anon` so `expect_rows` matches guest visibility.

Then set `SEARCH_RPC_SMOKE_DATABASE_URL` to that role’s connection string.

## How to run

```bash
# Against the dedicated smoke login (or any Campy Postgres URL that can SET ROLE)
DATABASE_URL='postgresql://search_smoke:…@…/postgres' npm run test:search-rpc-smoke

# Or call the script directly (no npm)
DATABASE_URL='…' ./scripts/search-rpc-sort-smoke.sh

# Local stack (once migrations bootstrap an empty DB — not yet true for Campy)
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
- Secret absent → run steps **skipped** (notice explains this is not coverage).

Always-on without a DB: `lib/search-rpc-sort-smoke-sync.test.ts` in `npm test`.

## Why not pgTAP yet

Repo had no `supabase/tests` / pgTAP pattern and no empty-DB bootstrap for
`supabase db reset`. Plain SQL + `psql` keeps the harness small and runnable
against hosted or a restored dump. Revisit pgTAP when local reset works.

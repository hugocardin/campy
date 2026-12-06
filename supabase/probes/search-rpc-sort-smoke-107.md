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

1. `search_campgrounds(sort_key := …, result_limit := 1)` (list)
2. `search_campgrounds_near(lat/lng/radius, sort_key := …, result_limit := 1)`

Empty result sets are fine; any SQL error fails the run.

## How to run

```bash
# Against hosted / any Campy Postgres URL
DATABASE_URL='postgresql://…' npm run test:search-rpc-smoke

# Or with URL already exported
npm run test:search-rpc-smoke

# Local stack (once migrations bootstrap an empty DB — not yet true for Campy)
./scripts/search-rpc-sort-smoke.sh --reset
```

Key drift without a DB:

```bash
npx tsx --test lib/search-rpc-sort-smoke-sync.test.ts
```

## CI

Job `Search RPC sort-key smoke` in `.github/workflows/ci.yml` runs the script
when repository secret `SEARCH_RPC_SMOKE_DATABASE_URL` is set (Postgres URL —
not the app service-role key). Without it the job no-ops with a notice.

Always-on without a DB: `lib/search-rpc-sort-smoke-sync.test.ts` in `npm test`.

Local reset path (when empty-DB bootstrap exists):
`./scripts/search-rpc-sort-smoke.sh --reset`.

## Why not pgTAP yet

Repo had no `supabase/tests` / pgTAP pattern and no empty-DB bootstrap for
`supabase db reset`. Plain SQL + `psql` keeps the harness small and runnable
against hosted or a restored dump. Revisit pgTAP when local reset works.

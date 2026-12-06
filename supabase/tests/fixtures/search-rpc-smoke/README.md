# Search RPC sort-key smoke fixture (#107)

Schema snapshot + minimal seed so CI can exercise `search_campgrounds` /
`search_campgrounds_near` as `anon` and `authenticated` **without**
`SEARCH_RPC_SMOKE_DATABASE_URL`.

Campy migrations are not an empty-DB bootstrap (no `CREATE TABLE` for parks /
sites), so this fixture replaces `supabase db reset` for the smoke gate.

**Generated files** (`01`–`04`, `MIGRATION_WATERMARK`) must only be updated via
`scripts/refresh-search-rpc-smoke-fixture.sh` (schema-only dumps; no row data).
Hand-maintained: `00_bootstrap.sql`, `05_seed.sql`.

| File | Role |
| --- | --- |
| `00_bootstrap.sql` | PostGIS extensions, `anon`/`authenticated`, `auth.uid` stubs |
| `01_private.sql` | `private` schema dump (adapted) |
| `02_search_private.sql` | `search_private` schema dump (adapted) |
| `03_public.sql` | `public` schema dump (adapted; stock PostGIS `public.*` extensions) |
| `04_grants.sql` | Filtered live ACLs + `search_private` EXECUTE |
| `05_seed.sql` | One active park + RV site (plain list/near `> 0`) |
| `MIGRATION_WATERMARK` | Newest `supabase/migrations` version at refresh; `--local` applies newer files on top |

Refresh dumps (maintainer, read-only):

```bash
DATABASE_URL='postgresql://…' ./scripts/refresh-search-rpc-smoke-fixture.sh
```

Run:

```bash
./scripts/search-rpc-sort-smoke.sh --local
```

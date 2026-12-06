# Search RPC sort-key smoke fixture (#107)

Schema snapshot + minimal seed so CI can exercise `search_campgrounds` /
`search_campgrounds_near` as `anon` and `authenticated` **without**
`SEARCH_RPC_SMOKE_DATABASE_URL`.

Campy migrations are not an empty-DB bootstrap (no `CREATE TABLE` for parks /
sites), so this fixture replaces `supabase db reset` for the smoke gate.

**Generated files** (`01`–`04`, `MIGRATION_WATERMARK`) must only be updated via
`scripts/refresh-search-rpc-smoke-fixture.sh` (schema-only dumps; no row data —
intentional for #107). Hand-maintained: `00_bootstrap.sql`, `05_seed.sql`.

| File | Role |
| --- | --- |
| `00_bootstrap.sql` | Prod-like `extensions` schema (pg_trgm/unaccent/…), cron stubs, auth roles |
| `01_private.sql` | `private` schema dump |
| `02_search_private.sql` | `search_private` schema dump |
| `03_public.sql` | `public` schema dump (keeps `extensions.*` qualifiers) |
| `04_grants.sql` | Filtered live ACLs + `search_private` EXECUTE |
| `05_seed.sql` | One active park + RV site (plain list/near `> 0`) |
| `MIGRATION_WATERMARK` | From live `schema_migrations` (max version with a repo file); `--local` applies newer files on top |

`--local` proves the prod `extensions.*` layout with a read-only SELECT
(`unaccent`, `word_similarity`, `OPERATOR(extensions.<%)`) after the watermark
step — no CREATE OR REPLACE that would leave a stale `campground_text_matches`.

Refresh dumps (maintainer, read-only):

```bash
DATABASE_URL='postgresql://…' ./scripts/refresh-search-rpc-smoke-fixture.sh
```

Run:

```bash
./scripts/search-rpc-sort-smoke.sh --local
```

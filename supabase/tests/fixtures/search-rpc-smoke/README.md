# Search RPC sort-key smoke fixture (#107 / #129)

Schema snapshot + minimal seed so CI can exercise `search_campgrounds` /
`search_campgrounds_near` as `anon` and `authenticated` **without**
`SEARCH_RPC_SMOKE_DATABASE_URL`.

Campy migrations are not an empty-DB bootstrap (no `CREATE TABLE` for parks /
sites), so this fixture replaces `supabase db reset` for the smoke gate.

**Generated files** (`01`–`04`, `MIGRATION_WATERMARK`) must only be updated via
`scripts/refresh-search-rpc-smoke-fixture.sh` (schema-only dumps; no row data —
intentional for #107). Hand-maintained: `00_bootstrap.sql`, `05_seed.sql`
(ephemeral `--local` only).

| File | Role |
| --- | --- |
| `00_bootstrap.sql` | Prod-like `extensions` schema (pg_trgm/unaccent/…), cron stubs, auth roles |
| `01_private.sql` | `private` schema dump |
| `02_search_private.sql` | `search_private` schema dump |
| `03_public.sql` | `public` schema dump (keeps `extensions.*` qualifiers) |
| `04_grants.sql` | Filtered live ACLs from `public` **and** `search_private` dumps |
| `05_seed.sql` | Two nearby parks + sites; review on last-by-name park |
| `MIGRATION_WATERMARK` | From live `schema_migrations` (max version with a repo file); `--local` applies newer files on top |

`--local` proves the prod `extensions.*` layout with a read-only SELECT
(`unaccent`, `word_similarity`, `OPERATOR(extensions.<%)`) after the watermark
step — no CREATE OR REPLACE that would leave a stale `campground_text_matches`.

## CI image / client

- CI pins `postgis/postgis:17-3.5` by digest via `SEARCH_RPC_SMOKE_POSTGIS_IMAGE`
  (linux/amd64 index). Dependabot does **not** scan that env pin — bump manually
  when refreshing the fixture or after PostGIS/PG security notices.
- Local runs default to the floating `postgis/postgis:17-3.5` tag (works on
  arm64); set `SEARCH_RPC_SMOKE_POSTGIS_IMAGE` to the CI digest to match CI.
- CI installs `postgresql-client-17` from PGDG via `scripts/ci/install-psql-17.sh`
  (fingerprint-pinned key).

Refresh dumps (maintainer, read-only):

```bash
DATABASE_URL='postgresql://…' ./scripts/refresh-search-rpc-smoke-fixture.sh
```

Run:

```bash
./scripts/search-rpc-sort-smoke.sh --local
```

The occupancy RPC smoke (`scripts/occupancy-rpc-smoke.sh`, #143) reuses this
same schema fixture + watermark; it seeds park_ops rows inside its SQL
transaction and does not need a separate dump set.

`scripts/sql-smoke.sh` (#167) boots this fixture once and runs every
`supabase/tests/*_smoke.sql` suite sequentially, including
`age_bands_smoke.sql`, `bookings_and_holds_smoke.sql`,
`search_rpc_filters_smoke.sql`, `pet_fees_smoke.sql`, and
`security_advisor_smoke.sql`.

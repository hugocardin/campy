# Probe: automated search RPC sort-key smoke (#107)

Parked from #104 (A26). Manual probes + TS sort-key unit tests do not catch
missing columns, EXECUTE grants, or `security_invoker` RLS regressions (near
`guest_count_norm` shipped live with no CI signal).

Harness landed in [#110](https://github.com/hugocardin/campy/pull/110);
live `search_smoke` ops docs in [#116](https://github.com/hugocardin/campy/pull/116);
**local PostGIS fixture as the default CI gate** — [#128](https://github.com/hugocardin/campy/pull/128).

## Harness

| Piece | Path |
| --- | --- |
| SQL | `supabase/tests/search_rpc_sort_smoke.sql` |
| Runner | `scripts/search-rpc-sort-smoke.sh` (`--local` default, `--live` opt-in) |
| Local fixture | `supabase/tests/fixtures/search-rpc-smoke/` (+ `MIGRATION_WATERMARK`) |
| Fixture refresh | `scripts/refresh-search-rpc-smoke-fixture.sh` |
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

Smoke SQL is a single `BEGIN`…`ROLLBACK` transaction (no durable writes), so the
login may use `default_transaction_read_only = on`.

## Why a fixture (not migration `db reset`)

Migrations assume a pre-existing hosted catalog (`CREATE TABLE` for parks/sites
is absent). Local CI therefore boots `postgis/postgis:17-3.5` (**digest-pinned**
via `SEARCH_RPC_SMOKE_POSTGIS_IMAGE` in CI; #129 — bump manually; Dependabot
does not scan that env), loads a schema snapshot under
`supabase/tests/fixtures/search-rpc-smoke/`, seeds **two nearby** active parks
(review on the park that sorts last by name), **applies every
`supabase/migrations/*.sql` newer than `MIGRATION_WATERMARK`** (watermark from
live `schema_migrations`, preferring `max(version)` that has a matching file in
the repo), proves the `extensions.*` layout with a read-only SELECT (`unaccent` /
`word_similarity` / `OPERATOR(extensions.<%)` — no CREATE OR REPLACE),
then runs the smoke SQL (list + near order asserts for name/price/city and a
rating-sort top ≠ name ASC check when seed UUIDs are present). Bootstrap installs
`pg_trgm` / `unaccent` into schema `extensions` (prod layout) and stubs
`cron.schedule` / `cron.unschedule`. CI uses `postgresql-client-17` from PGDG
(`scripts/ci/install-psql-17.sh`). Refresh dumps with
`scripts/refresh-search-rpc-smoke-fixture.sh` when live schema drifts (`04_grants`
comes from filtered `public` + `search_private` ACL dumps — no hand-written
`search_private` block).

## Dedicated smoke login (live Campy, optional)

Do **not** put the `postgres` owner URL (or the app service-role key) in
`SEARCH_RPC_SMOKE_DATABASE_URL`.

Live Campy is expected to have LOGIN `search_smoke` with:

- `NOINHERIT` on the role
- `GRANT anon, authenticated TO search_smoke WITH INHERIT FALSE`
- no direct `public` table grants on `search_smoke` itself
- `CONNECTION LIMIT 2`
- `statement_timeout = 30s`, `idle_in_transaction_session_timeout = 30s`
- `default_transaction_read_only = on`

Session starts privilege-less; smoke SQL uses `SET LOCAL ROLE` into
`anon` / `authenticated`. Catalog/origin counts run under anon so
`expect_rows` matches guest visibility.

Re-verify (do not trust a dated snapshot):

```sql
SELECT r.rolcanlogin, r.rolinherit, r.rolconnlimit,
       g.rolname AS member_of, m.inherit_option, m.set_option
FROM pg_roles r
JOIN pg_auth_members m ON m.member = r.oid
JOIN pg_roles g ON g.oid = m.roleid
WHERE r.rolname = 'search_smoke'
ORDER BY g.rolname;

SELECT unnest(setconfig) AS setting
FROM pg_db_role_setting
WHERE setrole = (SELECT oid FROM pg_roles WHERE rolname = 'search_smoke');
```

### Password (maintainer)

Password is **not** stored in git/chat. Prefer client-side SCRAM so cleartext
never hits the SQL editor history / statement logs:

```bash
# As postgres against Campy (pooler session mode or direct):
psql "$DATABASE_URL" -c '\password search_smoke'
```

Avoid `ALTER ROLE … PASSWORD '<plaintext>'` in the Dashboard SQL editor when
possible. If you must use SQL, pass a precomputed `SCRAM-SHA-256$…` verifier
instead of cleartext.

Pick a long **alphanumeric** password (or percent-encode `@ : / ? # %` in the
URL). The value sits inside a connection URL; unencoded specials break `psql`
parsing with confusing errors.

### Recreate (only if the role is missing)

```sql
-- Run once as postgres / dashboard SQL (not a migration).
-- Campy is on Postgres 17: WITH INHERIT FALSE + NOINHERIT.
CREATE ROLE search_smoke LOGIN NOINHERIT;  -- then: psql \password search_smoke
GRANT anon, authenticated TO search_smoke WITH INHERIT FALSE;
ALTER ROLE search_smoke CONNECTION LIMIT 2;
ALTER ROLE search_smoke SET statement_timeout = '30s';
ALTER ROLE search_smoke SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE search_smoke SET default_transaction_read_only = on;
-- No table grants on search_smoke itself.
```

### Connection string (for the GitHub secret)

Prefer the **session pooler** (port **5432**) so GitHub-hosted runners can
reach the DB over IPv4. Supabase’s direct `db.<ref>.supabase.co` host is
IPv6-only without the paid IPv4 add-on; `ubuntu-latest` has no IPv6 egress.
Session mode keeps one backend for the connection, so `SET LOCAL ROLE` in the
smoke transaction works (transaction-mode pooler is also fine for this script).

Username form is `search_smoke.<project-ref>`. Copy the **exact** host from
Dashboard → **Connect** → **Session pooler** (prefix may be `aws-0-…` or
`aws-1-…`; a hand-built wrong prefix fails with `Tenant or user not found`):

```text
postgresql://search_smoke.<project-ref>:<password>@<session-pooler-host>:5432/postgres?sslmode=require
```

Repo → **Settings → Secrets and variables → Actions** → create
`SEARCH_RPC_SMOKE_DATABASE_URL` with that URL. Agents cannot set Actions
secrets (integration 403); this step is maintainer-only.

## How to run

```bash
# Default CI gate — local PostGIS + fixture (Docker required)
npm run test:search-rpc-smoke
./scripts/search-rpc-sort-smoke.sh --local

# Against the dedicated smoke login (after password + secret, or local env)
DATABASE_URL='postgresql://search_smoke.<ref>:…@<session-pooler-host>:5432/postgres?sslmode=require' \
  ./scripts/search-rpc-sort-smoke.sh --live

# Refresh fixture dumps from live (maintainer; postgres URL, read-only)
DATABASE_URL='postgresql://…' ./scripts/refresh-search-rpc-smoke-fixture.sh
```

Key drift without a DB:

```bash
npx tsx --test lib/search-rpc-sort-smoke-sync.test.ts
```

## CI

Jobs in `.github/workflows/ci.yml`:

1. **`Search RPC sort-key smoke`** (default gate) — always runs
   `./scripts/search-rpc-sort-smoke.sh --local` (Docker PostGIS + fixture).
   No live secret.
2. **`Search RPC sort-key smoke (live opt-in)`** — secret present →
   `./scripts/search-rpc-sort-smoke.sh --live`. Secret absent → skip cleanly
   (`::notice`); job still succeeds unless `vars.SEARCH_RPC_SMOKE_REQUIRED=true`
   on a non-fork, non-Dependabot run.

Always-on without a DB: `lib/search-rpc-sort-smoke-sync.test.ts` in `npm test`.

## Issue status

Leave [#107](https://github.com/hugocardin/campy/issues/107) open until a
maintainer sets `SEARCH_RPC_SMOKE_DATABASE_URL` (and confirms one green live
smoke run). Local fixture CI covers the missing-column / grant / RLS signal
without that secret.

## Why not pgTAP yet

Repo had no prior pgTAP pattern. Plain SQL + `psql` keeps the harness small and
runnable against both the local fixture and hosted Postgres. Revisit pgTAP when
useful.

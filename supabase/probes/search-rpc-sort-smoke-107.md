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

Smoke SQL is a single `BEGIN`…`ROLLBACK` transaction (no durable writes), so the
login may use `default_transaction_read_only = on`.

## Dedicated smoke login (live Campy)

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
# Against the dedicated smoke login (after password + secret, or local env)
DATABASE_URL='postgresql://search_smoke.<ref>:…@<session-pooler-host>:5432/postgres?sslmode=require' \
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
  succeeds. **Opt-in is intentional** until a maintainer sets the secret and
  confirms a green live run (forks never receive the secret).
- Optional later: set repo variable `SEARCH_RPC_SMOKE_REQUIRED=true` so a
  missing secret fails loudly on non-fork, non-Dependabot runs (wired in the
  workflow; default unset keeps skip-green behavior). Do **not** rely on
  Dependabot seeing Actions secrets — the job skips the required gate when
  `github.actor` is `dependabot[bot]`.

Always-on without a DB: `lib/search-rpc-sort-smoke-sync.test.ts` in `npm test`.

## Issue status

Leave [#107](https://github.com/hugocardin/campy/issues/107) open until a
maintainer sets `SEARCH_RPC_SMOKE_DATABASE_URL` (and confirms one green live
smoke run). Empty-DB `supabase db reset` bootstrap is explicitly out of scope.

## Why not pgTAP yet

Repo had no prior pgTAP pattern and no empty-DB bootstrap for
`supabase db reset`. Plain SQL + `psql` keeps the harness small and runnable
against hosted Postgres. Revisit pgTAP when local reset works.

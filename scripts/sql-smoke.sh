#!/usr/bin/env bash
# Sequential SQL smoke runner (#167).
#
# Boots the shared search-rpc PostGIS fixture once, applies migrations newer
# than MIGRATION_WATERMARK, then runs every supabase/tests/*_smoke.sql file
# in sorted order against that same database. Each suite is a BEGIN/ROLLBACK
# transaction so later files see the fixture seed, not leftover smoke rows.
#
# Usage:
#   npm run test:sql-smoke                 # local PostGIS fixture (default)
#   ./scripts/sql-smoke.sh --local         # same
#   ./scripts/sql-smoke.sh --reset         # alias of --local
#
# Modes:
#   --local (default)  Boot postgis/postgis:17-3.5 (CI pins by digest via
#                      SQL_SMOKE_POSTGIS_IMAGE, falling back to
#                      SEARCH_RPC_SMOKE_POSTGIS_IMAGE), load
#                      supabase/tests/fixtures/search-rpc-smoke/, apply
#                      supabase/migrations newer than MIGRATION_WATERMARK,
#                      run every *_smoke.sql. No GitHub / live secrets.
#                      Requires docker + psql 17.
#
# Dedicated search / occupancy runners remain for focused local runs. This
# script is the CI gate that all domain smoke files execute sequentially.
# Do not point it at the shared/live Supabase project.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# shellcheck source=lib/rpc-smoke-fixture.sh
source "$ROOT/scripts/lib/rpc-smoke-fixture.sh"

SQL_DIR="supabase/tests"
FIXTURE_DIR="supabase/tests/fixtures/search-rpc-smoke"
MIG_DIR="supabase/migrations"
SYNC_TEST="lib/search-rpc-sort-smoke-sync.test.ts"
POSTGIS_IMAGE="${SQL_SMOKE_POSTGIS_IMAGE:-${SEARCH_RPC_SMOKE_POSTGIS_IMAGE:-postgis/postgis:17-3.5}}"
CONTAINER_NAME="${SQL_SMOKE_CONTAINER:-campy-sql-smoke-$$}"

MODE="local"
for arg in "$@"; do
  case "$arg" in
    --local|--reset) MODE="local" ;;
    -h|--help)
      awk 'NR>1 && /^#/ {sub(/^# ?/,""); print; next} NR>1 {exit}' "$0"
      exit 0
      ;;
    *)
      echo "unknown arg: $arg" >&2
      exit 2
      ;;
  esac
done

if [[ "$MODE" != "local" ]]; then
  echo "internal error: unknown mode $MODE" >&2
  exit 2
fi

if ! command -v psql >/dev/null 2>&1; then
  echo "psql is required (postgresql-client)." >&2
  exit 1
fi

mapfile -t SMOKE_FILES < <(
  find "$SQL_DIR" -maxdepth 1 -type f -name '*_smoke.sql' | LC_ALL=C sort
)

if ((${#SMOKE_FILES[@]} == 0)); then
  echo "no ${SQL_DIR}/*_smoke.sql files discovered" >&2
  exit 1
fi

echo "Discovered ${#SMOKE_FILES[@]} SQL smoke suite(s):"
for f in "${SMOKE_FILES[@]}"; do
  echo "  $f"
done

run_python_drift_guard() {
  local ts_file="lib/campground-search.ts"
  local sql_file="supabase/tests/search_rpc_sort_smoke.sql"
  local ts_keys sql_keys
  if ! command -v python3 >/dev/null 2>&1; then
    echo "python3 is required when tsx/node_modules are unavailable." >&2
    exit 1
  fi
  ts_keys="$(
    python3 - "$ts_file" <<'PY'
import re, sys
text = open(sys.argv[1], encoding="utf-8").read()
m = re.search(
    r"export const CAMPGROUND_SORT_KEYS\s*=\s*\[(.*?)\]\s*as const",
    text,
    re.S,
)
if not m:
    raise SystemExit("CAMPGROUND_SORT_KEYS not found in " + sys.argv[1])
keys = re.findall(r"\"([^\"]+)\"", m.group(1))
if not keys:
    raise SystemExit("no keys parsed from CAMPGROUND_SORT_KEYS")
print("\n".join(sorted(keys)))
PY
  )"
  sql_keys="$(
    python3 - "$sql_file" <<'PY'
import re, sys
text = open(sys.argv[1], encoding="utf-8").read()
m = re.search(
    r"sort_keys\s+text\[\]\s*:=\s*ARRAY\[(.*?)\]",
    text,
    re.S,
)
if not m:
    raise SystemExit("sort_keys ARRAY not found in " + sys.argv[1])
keys = re.findall(r"'([^']+)'", m.group(1))
if not keys:
    raise SystemExit("no keys parsed from SQL sort_keys")
print("\n".join(sorted(keys)))
PY
  )"
  if [[ -z "$ts_keys" || -z "$sql_keys" ]]; then
    echo "drift check produced empty key lists (parser failed or python3 error)." >&2
    exit 1
  fi
  if [[ "$ts_keys" != "$sql_keys" ]]; then
    echo "CAMPGROUND_SORT_KEYS drift between TypeScript and SQL smoke." >&2
    exit 1
  fi
  echo "sort keys OK"
}

echo "Checking CAMPGROUND_SORT_KEYS ↔ SQL sync…"
tsx_bin=""
if [[ -x "./node_modules/.bin/tsx" ]]; then
  tsx_bin="./node_modules/.bin/tsx"
elif command -v tsx >/dev/null 2>&1; then
  tsx_bin="tsx"
fi
if [[ -n "$tsx_bin" ]]; then
  "$tsx_bin" --test "$SYNC_TEST"
  echo "TS sync test passed."
else
  echo "tsx unavailable — falling back to python drift guard."
  run_python_drift_guard
fi

run_all_smokes() {
  local db_url="$1"
  local source_label="$2"
  local sql
  echo "DB source: $source_label ($(rpc_smoke_redact_url "$db_url"))"
  for sql in "${SMOKE_FILES[@]}"; do
    echo "Running $sql…"
    psql "$db_url" \
      -v ON_ERROR_STOP=1 \
      -v QUIET=1 \
      -f "$sql"
    echo "passed $sql"
  done
  echo "SQL smoke suites passed (${#SMOKE_FILES[@]} file(s), sequential, shared fixture)."
}

if [[ -n "${SQL_SMOKE_LOCAL_DATABASE_URL:-}" ]]; then
  echo "SQL_SMOKE_LOCAL_DATABASE_URL is set — using that local DB (no docker boot)."
  # Writable suites RESET ROLE and seed rows; refuse hosted / search_smoke URLs.
  rpc_smoke_guard_writable_url "$SQL_SMOKE_LOCAL_DATABASE_URL" 0
fi

rpc_smoke_boot_local_postgis \
  "$POSTGIS_IMAGE" \
  "$CONTAINER_NAME" \
  "${SQL_SMOKE_LOCAL_DATABASE_URL:-}"

if [[ -n "${SQL_SMOKE_LOCAL_DATABASE_URL:-}" ]]; then
  run_all_smokes "$RPC_SMOKE_DB_URL" "SQL_SMOKE_LOCAL_DATABASE_URL"
else
  run_all_smokes "$RPC_SMOKE_DB_URL" "local PostGIS fixture (+ migrations after watermark)"
fi

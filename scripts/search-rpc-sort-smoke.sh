#!/usr/bin/env bash
# Search RPC sort-key smoke (#107).
#
# Ensures supabase/tests/search_rpc_sort_smoke.sql stays aligned with
# lib/campground-search.ts CAMPGROUND_SORT_KEYS, then runs the SQL as a
# transaction against a Postgres URL (anon + authenticated × each sort key ×
# list + near RPCs).
#
# Usage:
#   npm run test:search-rpc-smoke
#   DATABASE_URL=postgres://... ./scripts/search-rpc-sort-smoke.sh
#   ./scripts/search-rpc-sort-smoke.sh --reset   # local supabase db reset first
#
# DB resolution order:
#   1. $DATABASE_URL
#   2. `supabase status -o env` DB URL after local `supabase start`
#
# Note: Campy migrations are not yet a full empty-DB bootstrap (no CREATE TABLE
# for campgrounds/sites/…). `--reset` only works once a baseline schema exists
# locally; until then use DATABASE_URL (hosted or a restored dump).

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

TS_FILE="lib/campground-search.ts"
SQL_FILE="supabase/tests/search_rpc_sort_smoke.sql"
DO_RESET=0

for arg in "$@"; do
  case "$arg" in
    --reset) DO_RESET=1 ;;
    -h|--help)
      sed -n '2,20p' "$0" | sed 's/^# \?//'
      exit 0
      ;;
    *)
      echo "unknown arg: $arg" >&2
      exit 2
      ;;
  esac
done

if ! command -v psql >/dev/null 2>&1; then
  echo "psql is required (postgresql-client)." >&2
  exit 1
fi

if [[ ! -f "$TS_FILE" || ! -f "$SQL_FILE" ]]; then
  echo "missing $TS_FILE or $SQL_FILE" >&2
  exit 1
fi

# Extract quoted sort keys from CAMPGROUND_SORT_KEYS = [ ... ] as const.
mapfile -t TS_KEYS < <(
  python3 - "$TS_FILE" <<'PY'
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
)

# Extract keys from the SQL ARRAY[ ... ] literal after "sort_keys text[] :=".
mapfile -t SQL_KEYS < <(
  python3 - "$SQL_FILE" <<'PY'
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
)

if [[ "${TS_KEYS[*]}" != "${SQL_KEYS[*]}" ]]; then
  echo "CAMPGROUND_SORT_KEYS drift between TypeScript and SQL smoke:" >&2
  echo "  ts:  ${TS_KEYS[*]}" >&2
  echo "  sql: ${SQL_KEYS[*]}" >&2
  exit 1
fi

echo "sort keys OK (${#TS_KEYS[@]}): ${TS_KEYS[*]}"

resolve_db_url() {
  if [[ -n "${DATABASE_URL:-}" ]]; then
    printf '%s' "$DATABASE_URL"
    return 0
  fi
  if command -v npx >/dev/null 2>&1; then
    local status_env
    if status_env="$(npx supabase status -o env 2>/dev/null)"; then
      local url
      url="$(printf '%s\n' "$status_env" | sed -n 's/^DB_URL=//p' | tail -n1)"
      # Strip surrounding quotes if present.
      url="${url%\"}"
      url="${url#\"}"
      if [[ -n "$url" ]]; then
        printf '%s' "$url"
        return 0
      fi
    fi
  fi
  return 1
}

if [[ "$DO_RESET" -eq 1 ]]; then
  echo "Running supabase start + db reset…"
  npx supabase start
  npx supabase db reset
fi

if ! DB_URL="$(resolve_db_url)"; then
  echo "No database URL. Set DATABASE_URL or start local supabase (supabase start)." >&2
  echo "Tip: after a usable local stack, ./scripts/search-rpc-sort-smoke.sh --reset" >&2
  exit 1
fi

echo "Running $SQL_FILE…"
# ON_ERROR_STOP so RAISE EXCEPTION / SQL errors fail the script.
# NOTICE lines (ok role=…) print to stderr via psql.
psql "$DB_URL" \
  -v ON_ERROR_STOP=1 \
  -v QUIET=1 \
  -f "$SQL_FILE"

echo "search RPC sort-key smoke passed (${#TS_KEYS[@]} keys × anon/authenticated × list/near)."

#!/usr/bin/env bash
# Search RPC sort-key smoke (#107).
#
# Aligns supabase/tests/search_rpc_sort_smoke.sql with
# lib/campground-search.ts CAMPGROUND_SORT_KEYS, then runs the SQL as a
# transaction against a Postgres URL (anon + authenticated × each sort key ×
# list + near, unfiltered + filtered).
#
# Usage:
#   npm run test:search-rpc-smoke
#   DATABASE_URL=postgres://... ./scripts/search-rpc-sort-smoke.sh
#   ./scripts/search-rpc-sort-smoke.sh --reset   # local supabase db reset first
#
# DB resolution order:
#   1. $DATABASE_URL
#   2. `supabase status -o env` DB URL when `supabase` is already on PATH
#      (never `npx supabase` — unpinned registry install)
#
# Prefer DATABASE_URL for dedicated smoke LOGIN search_smoke
# (GRANT anon, authenticated WITH INHERIT FALSE) — not the postgres owner URL.
# See supabase/probes/search-rpc-sort-smoke-107.md.
#
# Note: Campy migrations are not yet a full empty-DB bootstrap (no CREATE TABLE
# for campgrounds/sites/…). `--reset` only works once a baseline schema exists
# locally; until then use DATABASE_URL (hosted or a restored dump).

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

TS_FILE="lib/campground-search.ts"
SQL_FILE="supabase/tests/search_rpc_sort_smoke.sql"
SYNC_TEST="lib/search-rpc-sort-smoke-sync.test.ts"
DO_RESET=0
DB_SOURCE=""

for arg in "$@"; do
  case "$arg" in
    --reset) DO_RESET=1 ;;
    -h|--help)
      sed -n '2,28p' "$0" | sed 's/^# \?//'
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

run_python_drift_guard() {
  if ! command -v python3 >/dev/null 2>&1; then
    echo "python3 is required when tsx/node_modules are unavailable." >&2
    exit 1
  fi

  # Process-substitution failures are not `set -e` fatal — empty-array
  # guards below reject a silent zero-key pass.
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

  if (( ${#TS_KEYS[@]} == 0 || ${#SQL_KEYS[@]} == 0 )); then
    echo "drift check produced empty key lists (parser failed or python3 error)." >&2
    echo "  ts count=${#TS_KEYS[@]} sql count=${#SQL_KEYS[@]}" >&2
    echo "Prefer: npm test / ./node_modules/.bin/tsx --test $SYNC_TEST" >&2
    exit 1
  fi

  if [[ "${TS_KEYS[*]}" != "${SQL_KEYS[*]}" ]]; then
    echo "CAMPGROUND_SORT_KEYS drift between TypeScript and SQL smoke:" >&2
    echo "  ts:  ${TS_KEYS[*]}" >&2
    echo "  sql: ${SQL_KEYS[*]}" >&2
    exit 1
  fi

  echo "sort keys OK (${#TS_KEYS[@]}): ${TS_KEYS[*]}"
}

echo "Checking CAMPGROUND_SORT_KEYS ↔ SQL sync…"
# Availability check only inside `if` — run the test outside so set -e
# makes a drift failure fatal (calling a failing command in `if` would swallow it).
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

redact_url() {
  # Strip password for logs: scheme://user:SECRET@host → scheme://user:***@host
  python3 - <<'PY' "$1"
import sys, re
u = sys.argv[1]
print(re.sub(r":([^:@/]+)@", r":***@", u, count=1))
PY
}

DB_URL=""
if [[ -n "${DATABASE_URL:-}" ]]; then
  DB_URL="$DATABASE_URL"
  DB_SOURCE="DATABASE_URL"
elif command -v supabase >/dev/null 2>&1; then
  # Only an already-installed CLI — never `npx supabase` (unpinned latest).
  status_env="$(supabase status -o env 2>/dev/null || true)"
  if [[ -n "$status_env" ]]; then
    url="$(printf '%s\n' "$status_env" | sed -n 's/^DB_URL=//p' | tail -n1)"
    url="${url%\"}"
    url="${url#\"}"
    if [[ -n "$url" ]]; then
      DB_URL="$url"
      DB_SOURCE="supabase status (local)"
    fi
  fi
fi

if [[ "$DO_RESET" -eq 1 ]]; then
  if ! command -v supabase >/dev/null 2>&1; then
    echo "--reset requires supabase on PATH (pinned install / setup-cli)." >&2
    echo "Refusing npx supabase (unpinned)." >&2
    exit 1
  fi
  echo "Running supabase start + db reset…"
  supabase start
  supabase db reset
  # Refresh URL from local status after reset.
  status_env="$(supabase status -o env 2>/dev/null || true)"
  url="$(printf '%s\n' "$status_env" | sed -n 's/^DB_URL=//p' | tail -n1)"
  url="${url%\"}"
  url="${url#\"}"
  if [[ -n "$url" ]]; then
    DB_URL="$url"
    DB_SOURCE="supabase status (local after --reset)"
  fi
fi

if [[ -z "$DB_URL" ]]; then
  echo "No database URL. Set DATABASE_URL or install supabase CLI and start a local stack." >&2
  echo "Tip: after a usable local stack, ./scripts/search-rpc-sort-smoke.sh --reset" >&2
  exit 1
fi

echo "DB source: $DB_SOURCE ($(redact_url "$DB_URL"))"
echo "Running $SQL_FILE…"
# ON_ERROR_STOP so RAISE EXCEPTION / SQL errors fail the script.
# NOTICE lines (ok role=…) print to stderr via psql.
psql "$DB_URL" \
  -v ON_ERROR_STOP=1 \
  -v QUIET=1 \
  -f "$SQL_FILE"

echo "search RPC sort-key smoke passed (sort keys × anon/authenticated × list/near × plain/filtered)."

#!/usr/bin/env bash
# Search RPC sort-key smoke (#107).
#
# Aligns supabase/tests/search_rpc_sort_smoke.sql with
# lib/campground-search.ts CAMPGROUND_SORT_KEYS, then runs the SQL as a
# transaction against Postgres (anon + authenticated × each sort key ×
# list + near, unfiltered + filtered).
#
# Usage:
#   npm run test:search-rpc-smoke              # local PostGIS fixture (default)
#   ./scripts/search-rpc-sort-smoke.sh --local # same
#   DATABASE_URL=postgres://… ./scripts/search-rpc-sort-smoke.sh --live
#   ./scripts/search-rpc-sort-smoke.sh --reset # alias of --local
#
# Modes:
#   --local (default)  Boot postgis/postgis:17-3.5, load
#                      supabase/tests/fixtures/search-rpc-smoke/, apply
#                      supabase/migrations newer than MIGRATION_WATERMARK,
#                      run smoke. No GitHub / live secrets. Requires docker + psql.
#   --live             Use $DATABASE_URL (e.g. SEARCH_RPC_SMOKE_DATABASE_URL
#                      for search_smoke LOGIN). Skip when unset in CI.
#
# Prefer --live DATABASE_URL for dedicated smoke LOGIN search_smoke
# (GRANT anon, authenticated WITH INHERIT FALSE) — not the postgres owner URL.
# See supabase/probes/search-rpc-sort-smoke-107.md.
#
# Note: Campy migrations are not an empty-DB bootstrap (no CREATE TABLE for
# parks/sites). Local CI loads a schema fixture snapshot, then applies any
# branch migrations newer than the fixture watermark so this PR's SQL is tested.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

TS_FILE="lib/campground-search.ts"
SQL_FILE="supabase/tests/search_rpc_sort_smoke.sql"
SYNC_TEST="lib/search-rpc-sort-smoke-sync.test.ts"
FIXTURE_DIR="supabase/tests/fixtures/search-rpc-smoke"
MIG_DIR="supabase/migrations"
POSTGIS_IMAGE="${SEARCH_RPC_SMOKE_POSTGIS_IMAGE:-postgis/postgis:17-3.5}"
# Unique per process unless explicitly overridden (avoid colliding local runs).
CONTAINER_NAME="${SEARCH_RPC_SMOKE_CONTAINER:-campy-search-rpc-smoke-$$}"

MODE="local"
for arg in "$@"; do
  case "$arg" in
    --local|--reset) MODE="local" ;;
    --live) MODE="live" ;;
    -h|--help)
      sed -n '2,34p' "$0" | sed 's/^# \?//'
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

run_smoke_sql() {
  local db_url="$1"
  local source_label="$2"
  echo "DB source: $source_label ($(redact_url "$db_url"))"
  echo "Running $SQL_FILE…"
  # ON_ERROR_STOP so RAISE EXCEPTION / SQL errors fail the script.
  # NOTICE lines (ok role=…) print to stderr via psql.
  psql "$db_url" \
    -v ON_ERROR_STOP=1 \
    -v QUIET=1 \
    -f "$SQL_FILE"
  echo "search RPC sort-key smoke passed (sort keys × anon/authenticated × list/near × plain/filtered)."
}

apply_migrations_after_watermark() {
  local db_url="$1"
  local watermark_file="$FIXTURE_DIR/MIGRATION_WATERMARK"
  local watermark count=0
  local -a migs=()
  local mig base ver

  if [[ ! -f "$watermark_file" ]]; then
    echo "missing $watermark_file — refresh fixture or set watermark." >&2
    exit 1
  fi
  watermark="$(tr -d '[:space:]' < "$watermark_file")"
  if [[ ! "$watermark" =~ ^[0-9]{14}$ ]]; then
    echo "invalid MIGRATION_WATERMARK '$watermark' (want 14-digit version)." >&2
    exit 1
  fi

  if [[ ! -d "$MIG_DIR" ]]; then
    echo "missing migrations dir $MIG_DIR" >&2
    exit 1
  fi

  # Pure bash — no process-sub / python fail-soft. Empty only when none newer.
  shopt -s nullglob
  for mig in "$MIG_DIR"/*.sql; do
    base="$(basename "$mig")"
    ver="${base:0:14}"
    if [[ ! "$ver" =~ ^[0-9]{14}$ ]]; then
      echo "skipping oddly named migration: $base" >&2
      continue
    fi
    # Lexicographic compare is safe for fixed-width YYYYMMDDHHMMSS.
    if [[ "$ver" > "$watermark" ]]; then
      migs+=("$mig")
    fi
  done
  shopt -u nullglob

  # Sort by basename (version order).
  if ((${#migs[@]} > 0)); then
    local sorted
    sorted="$(printf '%s\n' "${migs[@]}" | LC_ALL=C sort)"
    # Command substitution honors set -e if sort fails.
    mapfile -t migs <<< "$sorted"
  fi

  for mig in "${migs[@]+"${migs[@]}"}"; do
    [[ -z "$mig" ]] && continue
    echo "Applying migration newer than watermark $watermark: $(basename "$mig")…"
    psql "$db_url" -v ON_ERROR_STOP=1 -f "$mig" >/dev/null
    count=$((count + 1))
  done

  if (( count == 0 )); then
    echo "No migrations newer than watermark $watermark."
  else
    echo "Applied $count migration(s) after watermark $watermark."
  fi
}

# Prove raw migrations that call extensions.* can run on this fixture
# (CREATE OR REPLACE — idempotent against the dump).
prove_extensions_apply_path() {
  local db_url="$1"
  local proof_mig="$MIG_DIR/20261116041259_campground_text_matches_word_similarity.sql"
  if [[ ! -f "$proof_mig" ]]; then
    echo "missing proof migration $proof_mig" >&2
    exit 1
  fi
  echo "Proving extensions.* apply path via $(basename "$proof_mig")…"
  psql "$db_url" -v ON_ERROR_STOP=1 -c \
    "SELECT extensions.unaccent('Café') AS u, extensions.word_similarity('ab','abc') AS w;" \
    >/dev/null
  psql "$db_url" -v ON_ERROR_STOP=1 -f "$proof_mig" >/dev/null
  echo "extensions.* apply path OK."
}

load_local_fixture() {
  local db_url="$1"
  local f
  for f in \
    00_bootstrap.sql \
    01_private.sql \
    02_search_private.sql \
    03_public.sql \
    04_grants.sql \
    05_seed.sql
  do
    if [[ ! -f "$FIXTURE_DIR/$f" ]]; then
      echo "missing fixture $FIXTURE_DIR/$f" >&2
      exit 1
    fi
    echo "Loading $FIXTURE_DIR/$f…"
    # Grants included: ON_ERROR_STOP=1 — no silent false green on ACL load.
    psql "$db_url" -v ON_ERROR_STOP=1 -f "$FIXTURE_DIR/$f" >/dev/null
  done
  apply_migrations_after_watermark "$db_url"
  prove_extensions_apply_path "$db_url"
}

docker_bin() {
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    echo docker
    return
  fi
  # Non-interactive only — never hang on a sudo password prompt.
  if command -v sudo >/dev/null 2>&1 && sudo -n docker info >/dev/null 2>&1; then
    echo "sudo -n docker"
    return
  fi
  echo ""
}

run_local() {
  local db_url host_port
  # Escape hatch: reuse an already-loaded local DB (dev iteration).
  if [[ -n "${SEARCH_RPC_SMOKE_LOCAL_DATABASE_URL:-}" ]]; then
    run_smoke_sql "$SEARCH_RPC_SMOKE_LOCAL_DATABASE_URL" "SEARCH_RPC_SMOKE_LOCAL_DATABASE_URL"
    return
  fi

  SMOKE_DOCKER="$(docker_bin)"
  if [[ -z "$SMOKE_DOCKER" ]]; then
    echo "--local requires Docker (postgis/postgis:17-3.5)." >&2
    echo "Or set SEARCH_RPC_SMOKE_LOCAL_DATABASE_URL to a preloaded fixture DB." >&2
    exit 1
  fi

  echo "Starting $POSTGIS_IMAGE as $CONTAINER_NAME (ephemeral host port)…"
  # shellcheck disable=SC2086 # intentional word-split for "sudo -n docker"
  $SMOKE_DOCKER rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
  # Bind loopback only; let Docker pick a free host port (no fixed 54329 clash).
  # shellcheck disable=SC2086
  $SMOKE_DOCKER run -d --name "$CONTAINER_NAME" \
    -e POSTGRES_PASSWORD=postgres \
    -p 127.0.0.1::5432 \
    "$POSTGIS_IMAGE" >/dev/null

  cleanup_container() {
    # shellcheck disable=SC2086
    ${SMOKE_DOCKER:-docker} rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
  }
  trap cleanup_container EXIT

  # shellcheck disable=SC2086
  host_port="$($SMOKE_DOCKER port "$CONTAINER_NAME" 5432/tcp | head -n1 | sed -E 's/.*:([0-9]+)$/\1/')"
  if [[ -z "$host_port" ]]; then
    echo "failed to resolve published host port for $CONTAINER_NAME" >&2
    exit 1
  fi
  echo "Published on 127.0.0.1:$host_port"

  db_url="postgresql://postgres:postgres@127.0.0.1:${host_port}/postgres"
  echo "Waiting for Postgres…"
  for _ in $(seq 1 60); do
    if psql "$db_url" -c 'select 1' >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
  if ! psql "$db_url" -c 'select 1' >/dev/null 2>&1; then
    echo "Postgres in $CONTAINER_NAME did not become ready." >&2
    exit 1
  fi

  load_local_fixture "$db_url"
  run_smoke_sql "$db_url" "local PostGIS fixture (+ migrations after watermark)"
}

run_live() {
  local db_url=""
  local db_source=""

  if [[ -n "${DATABASE_URL:-}" ]]; then
    db_url="$DATABASE_URL"
    db_source="DATABASE_URL"
  elif command -v supabase >/dev/null 2>&1; then
    # Only an already-installed CLI — never `npx supabase` (unpinned latest).
    local status_env url
    status_env="$(supabase status -o env 2>/dev/null || true)"
    if [[ -n "$status_env" ]]; then
      url="$(printf '%s\n' "$status_env" | sed -n 's/^DB_URL=//p' | tail -n1)"
      url="${url%\"}"
      url="${url#\"}"
      if [[ -n "$url" ]]; then
        db_url="$url"
        db_source="supabase status (local)"
      fi
    fi
  fi

  if [[ -z "$db_url" ]]; then
    echo "No database URL for --live. Set DATABASE_URL (search_smoke session pooler)." >&2
    exit 1
  fi

  run_smoke_sql "$db_url" "$db_source"
}

case "$MODE" in
  local) run_local ;;
  live) run_live ;;
  *)
    echo "internal error: unknown mode $MODE" >&2
    exit 2
    ;;
esac

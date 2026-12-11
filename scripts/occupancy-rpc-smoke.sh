#!/usr/bin/env bash
# Occupancy RPC smoke (#143 follow-up from #146).
#
# Boots the search-rpc PostGIS schema fixture (same dumps / watermark), applies
# migrations newer than MIGRATION_WATERMARK (includes park_ops E3 occupancy),
# then runs supabase/tests/occupancy_rpc_smoke.sql as a single transaction.
# The SQL seeds a park_ops owner + sites/bookings and asserts lifetime clamp,
# zero-capacity NULL rate, weekend edge weighting, grace-day booking, and
# booking_max_nights fallback — then ROLLBACKs.
#
# Usage:
#   npm run test:occupancy-rpc-smoke              # local PostGIS fixture (default)
#   ./scripts/occupancy-rpc-smoke.sh --local      # same
#   OCCUPANCY_RPC_SMOKE_DATABASE_URL=postgres://… ./scripts/occupancy-rpc-smoke.sh --live
#   ./scripts/occupancy-rpc-smoke.sh --live --allow-remote   # remote host opt-in
#   ./scripts/occupancy-rpc-smoke.sh --reset      # alias of --local
#
# Modes:
#   --local (default)  Boot postgis/postgis:17-3.5 (CI pins by digest via
#                      OCCUPANCY_RPC_SMOKE_POSTGIS_IMAGE or falls back to
#                      SEARCH_RPC_SMOKE_POSTGIS_IMAGE), load
#                      supabase/tests/fixtures/search-rpc-smoke/, apply
#                      supabase/migrations newer than MIGRATION_WATERMARK,
#                      run smoke. No GitHub / live secrets. Requires docker +
#                      psql 17 (PGDG; matches pg_dump fixtures).
#   --live             Prefer $OCCUPANCY_RPC_SMOKE_DATABASE_URL, else local
#                      `supabase status` DB_URL. Writable URL required
#                      (seed + ROLLBACK). Do NOT use SEARCH_RPC_SMOKE_DATABASE_URL
#                      (read-only guest login). Generic $DATABASE_URL is ignored
#                      unless --allow-database-url is passed. Non-local hosts
#                      require --allow-remote.
#
# Note: Campy migrations are not an empty-DB bootstrap. Local CI reuses the
# search-rpc schema fixture, then applies branch migrations after the watermark
# so occupancy DDL from this tip is tested.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# shellcheck source=lib/rpc-smoke-fixture.sh
source "$ROOT/scripts/lib/rpc-smoke-fixture.sh"

SQL_FILE="supabase/tests/occupancy_rpc_smoke.sql"
FIXTURE_DIR="supabase/tests/fixtures/search-rpc-smoke"
MIG_DIR="supabase/migrations"
POSTGIS_IMAGE="${OCCUPANCY_RPC_SMOKE_POSTGIS_IMAGE:-${SEARCH_RPC_SMOKE_POSTGIS_IMAGE:-postgis/postgis:17-3.5}}"
CONTAINER_NAME="${OCCUPANCY_RPC_SMOKE_CONTAINER:-campy-occupancy-rpc-smoke-$$}"

MODE="local"
ALLOW_REMOTE=0
ALLOW_DATABASE_URL=0
for arg in "$@"; do
  case "$arg" in
    --local|--reset) MODE="local" ;;
    --live) MODE="live" ;;
    --allow-remote) ALLOW_REMOTE=1 ;;
    --allow-database-url) ALLOW_DATABASE_URL=1 ;;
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

if ! command -v psql >/dev/null 2>&1; then
  echo "psql is required (postgresql-client)." >&2
  exit 1
fi

if [[ ! -f "$SQL_FILE" ]]; then
  echo "missing $SQL_FILE" >&2
  exit 1
fi

run_smoke_sql() {
  local db_url="$1"
  local source_label="$2"
  echo "DB source: $source_label ($(rpc_smoke_redact_url "$db_url"))"
  echo "Running $SQL_FILE…"
  psql "$db_url" \
    -v ON_ERROR_STOP=1 \
    -v QUIET=1 \
    -f "$SQL_FILE"
  echo "occupancy RPC smoke passed (park_ops auth × mid/after/edge/grace/fallback)."
}

url_host_is_local() {
  python3 - <<'PY' "$1"
import sys, re
from urllib.parse import urlparse, unquote
u = sys.argv[1]
host = None
if "://" in u:
    host = urlparse(u).hostname
else:
    m = re.search(r"(?i)\bhost\s*=\s*([^\s]+)", u)
    if m:
        host = unquote(m.group(1).strip("'\"")).strip("[]")
if host in ("127.0.0.1", "localhost", "::1"):
    raise SystemExit(0)
raise SystemExit(1)
PY
}

run_local() {
  rpc_smoke_boot_local_postgis \
    "$POSTGIS_IMAGE" \
    "$CONTAINER_NAME" \
    "${OCCUPANCY_RPC_SMOKE_LOCAL_DATABASE_URL:-}"
  if [[ -n "${OCCUPANCY_RPC_SMOKE_LOCAL_DATABASE_URL:-}" ]]; then
    run_smoke_sql "$RPC_SMOKE_DB_URL" "OCCUPANCY_RPC_SMOKE_LOCAL_DATABASE_URL"
  else
    run_smoke_sql "$RPC_SMOKE_DB_URL" "local PostGIS fixture (+ migrations after watermark)"
  fi
}

run_live() {
  local db_url=""
  local db_source=""

  if [[ -n "${OCCUPANCY_RPC_SMOKE_DATABASE_URL:-}" ]]; then
    db_url="$OCCUPANCY_RPC_SMOKE_DATABASE_URL"
    db_source="OCCUPANCY_RPC_SMOKE_DATABASE_URL"
  elif (( ALLOW_DATABASE_URL == 1 )) && [[ -n "${DATABASE_URL:-}" ]]; then
    db_url="$DATABASE_URL"
    db_source="DATABASE_URL (--allow-database-url)"
  elif command -v supabase >/dev/null 2>&1; then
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
    echo "No database URL for --live." >&2
    echo "Set OCCUPANCY_RPC_SMOKE_DATABASE_URL (writable), or run local supabase." >&2
    echo "Generic DATABASE_URL requires --allow-database-url (easy to point at hosted)." >&2
    echo "Do not use SEARCH_RPC_SMOKE_DATABASE_URL (read-only guest login)." >&2
    exit 1
  fi

  if [[ "${db_url}" == *"search_smoke"* ]] || [[ -n "${SEARCH_RPC_SMOKE_DATABASE_URL:-}" && "$db_url" == "$SEARCH_RPC_SMOKE_DATABASE_URL" ]]; then
    echo "Refusing search_smoke / SEARCH_RPC_SMOKE_DATABASE_URL for occupancy smoke (needs writable park_ops seed)." >&2
    exit 1
  fi

  if (( ALLOW_REMOTE == 0 )) && ! url_host_is_local "$db_url"; then
    echo "Refusing non-local --live host without --allow-remote (seed inserts take locks / fire triggers)." >&2
    echo "Pass --allow-remote only for a dedicated writable smoke DB." >&2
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

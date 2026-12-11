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
#                      require --allow-remote (DSN parse + best-effort
#                      inet_server_addr). When DSN authority is loopback,
#                      private/Docker-bridge server addrs are accepted so
#                      `supabase start` / published Postgres work; this does
#                      NOT block SSH/port-forward tunnels to hosted DBs that
#                      report a private VPC address. Socket-only DSNs
#                      (postgresql:///db) count as local.
#                      OCCUPANCY_RPC_SMOKE_LOCAL_DATABASE_URL (--local escape)
#                      uses the same local/search_smoke guards.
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
  echo "occupancy RPC smoke passed (park_ops auth × mid/after/edge/grace/fallback/snapshots)."
}

refuse_search_smoke_url() {
  local db_url="$1"
  if [[ "${db_url}" == *"search_smoke"* ]] \
    || [[ -n "${SEARCH_RPC_SMOKE_DATABASE_URL:-}" && "$db_url" == "$SEARCH_RPC_SMOKE_DATABASE_URL" ]]; then
    echo "Refusing search_smoke / SEARCH_RPC_SMOKE_DATABASE_URL for occupancy smoke (needs writable park_ops seed)." >&2
    exit 1
  fi
}

# Reject URLs that look local in authority but override via query/hostaddr.
# Accepts loopback hostnames and socket-only URLs (postgresql:///dbname).
url_dsn_looks_local() {
  python3 - <<'PY' "$1"
import sys, re
from urllib.parse import urlparse, parse_qs, unquote

u = sys.argv[1]
local = {"127.0.0.1", "localhost", "::1"}

def bad(msg: str) -> None:
    print(msg, file=sys.stderr)
    raise SystemExit(1)

if "://" in u:
    p = urlparse(u)
    qs = parse_qs(p.query)
    if "host" in qs or "hostaddr" in qs:
        bad("URL query host/hostaddr overrides authority — refuse without --allow-remote")
    host = p.hostname
    # postgresql:///postgres → no host = unix socket (local)
    if host is None and not p.netloc:
        raise SystemExit(0)
else:
    if re.search(r"(?i)\bhostaddr\s*=", u):
        bad("keyword DSN hostaddr present — refuse without --allow-remote")
    m = re.search(r"(?i)\bhost\s*=\s*([^\s]+)", u)
    host = unquote(m.group(1).strip("'\"").strip("[]")) if m else None
    if host is None:
        # Keyword DSN with no host → libpq unix socket
        raise SystemExit(0)

if host in local:
    raise SystemExit(0)
bad(f"host {host!r} is not loopback")
PY
}

# After connect: unix socket (NULL), loopback, or private/Docker-bridge.
# supabase start / published Postgres often report 172.x inside the container
# even when the client DSN authority is 127.0.0.1. Best-effort only: a tunnel
# to a hosted DB that binds a private VPC address will also pass; public
# server addresses still fail without --allow-remote.
assert_connected_server_is_local() {
  local db_url="$1"
  local addr
  addr="$(psql "$db_url" -v ON_ERROR_STOP=1 -Atc \
    "SELECT COALESCE(host(inet_server_addr()), '')")"
  case "$addr" in
    ""|127.0.0.1|::1) return 0 ;;
  esac
  if python3 - <<'PY' "$addr"
import ipaddress, sys
a = sys.argv[1]
try:
    ip = ipaddress.ip_address(a)
except ValueError:
    raise SystemExit(1)
raise SystemExit(0 if (ip.is_private or ip.is_loopback or ip.is_link_local) else 1)
PY
  then
    return 0
  fi
  echo "Connected server addr '$addr' is not local/private; pass --allow-remote for a dedicated smoke DB." >&2
  exit 1
}

guard_writable_smoke_url() {
  local db_url="$1"
  refuse_search_smoke_url "$db_url"
  if (( ALLOW_REMOTE == 0 )); then
    url_dsn_looks_local "$db_url"
    assert_connected_server_is_local "$db_url"
  fi
}

run_local() {
  if [[ -n "${OCCUPANCY_RPC_SMOKE_LOCAL_DATABASE_URL:-}" ]]; then
    # Escape hatch must still be a throwaway local DB (same guards as --live).
    guard_writable_smoke_url "$OCCUPANCY_RPC_SMOKE_LOCAL_DATABASE_URL"
  fi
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

  guard_writable_smoke_url "$db_url"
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

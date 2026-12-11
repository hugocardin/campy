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
#   DATABASE_URL=postgres://… ./scripts/occupancy-rpc-smoke.sh --live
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
#   --live             Use $DATABASE_URL, else $OCCUPANCY_RPC_SMOKE_DATABASE_URL,
#                      else local `supabase status` DB_URL. Writable URL required
#                      (seed + ROLLBACK). Do NOT use SEARCH_RPC_SMOKE_DATABASE_URL
#                      (read-only guest login).
#
# Note: Campy migrations are not an empty-DB bootstrap. Local CI reuses the
# search-rpc schema fixture, then applies branch migrations after the watermark
# so occupancy DDL from this tip is tested.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

SQL_FILE="supabase/tests/occupancy_rpc_smoke.sql"
FIXTURE_DIR="supabase/tests/fixtures/search-rpc-smoke"
MIG_DIR="supabase/migrations"
POSTGIS_IMAGE="${OCCUPANCY_RPC_SMOKE_POSTGIS_IMAGE:-${SEARCH_RPC_SMOKE_POSTGIS_IMAGE:-postgis/postgis:17-3.5}}"
CONTAINER_NAME="${OCCUPANCY_RPC_SMOKE_CONTAINER:-campy-occupancy-rpc-smoke-$$}"

MODE="local"
for arg in "$@"; do
  case "$arg" in
    --local|--reset) MODE="local" ;;
    --live) MODE="live" ;;
    -h|--help)
      sed -n '2,36p' "$0" | sed 's/^# \?//'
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

redact_url() {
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
  psql "$db_url" \
    -v ON_ERROR_STOP=1 \
    -v QUIET=1 \
    -f "$SQL_FILE"
  echo "occupancy RPC smoke passed (park_ops auth × mid/after/edge/grace/fallback)."
}

apply_migrations_after_watermark() {
  local db_url="$1"
  local watermark_file="$FIXTURE_DIR/MIGRATION_WATERMARK"
  local watermark count=0
  local -a migs=()
  local mig base ver

  if [[ ! -f "$watermark_file" ]]; then
    echo "missing $watermark_file — refresh search-rpc fixture or set watermark." >&2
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

  shopt -s nullglob
  for mig in "$MIG_DIR"/*.sql; do
    base="$(basename "$mig")"
    ver="${base:0:14}"
    if [[ ! "$ver" =~ ^[0-9]{14}$ ]]; then
      echo "skipping oddly named migration: $base" >&2
      continue
    fi
    if [[ "$ver" > "$watermark" ]]; then
      migs+=("$mig")
    fi
  done
  shopt -u nullglob

  if ((${#migs[@]} > 0)); then
    local sorted
    sorted="$(printf '%s\n' "${migs[@]}" | LC_ALL=C sort)"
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

prove_extensions_layout() {
  local db_url="$1"
  echo "Proving extensions.* layout (unaccent, word_similarity, OPERATOR(<%))…"
  psql "$db_url" -v ON_ERROR_STOP=1 -c \
    "SELECT extensions.unaccent('Café') AS u,
            extensions.word_similarity('ab','abc') AS w,
            ('a' OPERATOR(extensions.<%) 'ab') AS op;" \
    >/dev/null
  echo "extensions.* layout OK."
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
    psql "$db_url" -v ON_ERROR_STOP=1 -f "$FIXTURE_DIR/$f" >/dev/null
  done
  apply_migrations_after_watermark "$db_url"
  prove_extensions_layout "$db_url"
}

docker_bin() {
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    echo docker
    return
  fi
  if command -v sudo >/dev/null 2>&1 && sudo -n docker info >/dev/null 2>&1; then
    echo "sudo -n docker"
    return
  fi
  echo ""
}

run_local() {
  local db_url host_port
  if [[ -n "${OCCUPANCY_RPC_SMOKE_LOCAL_DATABASE_URL:-}" ]]; then
    run_smoke_sql "$OCCUPANCY_RPC_SMOKE_LOCAL_DATABASE_URL" "OCCUPANCY_RPC_SMOKE_LOCAL_DATABASE_URL"
    return
  fi

  SMOKE_DOCKER="$(docker_bin)"
  if [[ -z "$SMOKE_DOCKER" ]]; then
    echo "--local requires Docker (postgis/postgis:17-3.5)." >&2
    echo "Or set OCCUPANCY_RPC_SMOKE_LOCAL_DATABASE_URL to a preloaded fixture DB." >&2
    exit 1
  fi

  echo "Starting $POSTGIS_IMAGE as $CONTAINER_NAME (ephemeral host port)…"
  # shellcheck disable=SC2086
  $SMOKE_DOCKER rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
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
  elif [[ -n "${OCCUPANCY_RPC_SMOKE_DATABASE_URL:-}" ]]; then
    db_url="$OCCUPANCY_RPC_SMOKE_DATABASE_URL"
    db_source="OCCUPANCY_RPC_SMOKE_DATABASE_URL"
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
    echo "Set DATABASE_URL or OCCUPANCY_RPC_SMOKE_DATABASE_URL (writable), or run local supabase." >&2
    echo "Do not use SEARCH_RPC_SMOKE_DATABASE_URL (read-only guest login)." >&2
    exit 1
  fi

  if [[ "${db_url}" == *"search_smoke"* ]] || [[ -n "${SEARCH_RPC_SMOKE_DATABASE_URL:-}" && "$db_url" == "$SEARCH_RPC_SMOKE_DATABASE_URL" ]]; then
    echo "Refusing search_smoke / SEARCH_RPC_SMOKE_DATABASE_URL for occupancy smoke (needs writable park_ops seed)." >&2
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

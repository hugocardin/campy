# Shared PostGIS fixture boot for Campy RPC smoke runners.
# Source from repo-root scripts after setting:
#   FIXTURE_DIR  (e.g. supabase/tests/fixtures/search-rpc-smoke)
#   MIG_DIR      (e.g. supabase/migrations)
#
# Provides: rpc_smoke_redact_url, rpc_smoke_docker_bin,
# rpc_smoke_apply_migrations_after_watermark, rpc_smoke_prove_extensions_layout,
# rpc_smoke_load_local_fixture, rpc_smoke_boot_local_postgis,
# rpc_smoke_refuse_search_smoke_url, rpc_smoke_url_dsn_looks_local,
# rpc_smoke_assert_connected_server_is_local, rpc_smoke_guard_writable_url.

rpc_smoke_redact_url() {
  # Mask secrets in URI and keyword DSNs for logs.
  python3 - <<'PY' "$1"
import sys, re
u = sys.argv[1]
u = re.sub(r":([^:@/]+)@", r":***@", u, count=1)
u = re.sub(r"(?i)\b(password|sslpassword)=([^\s&]*)", r"\1=***", u)
print(u)
PY
}

rpc_smoke_docker_bin() {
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

rpc_smoke_apply_migrations_after_watermark() {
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

rpc_smoke_prove_extensions_layout() {
  local db_url="$1"
  echo "Proving extensions.* layout (unaccent, word_similarity, OPERATOR(<%))…"
  psql "$db_url" -v ON_ERROR_STOP=1 -c \
    "SELECT extensions.unaccent('Café') AS u,
            extensions.word_similarity('ab','abc') AS w,
            ('a' OPERATOR(extensions.<%) 'ab') AS op;" \
    >/dev/null
  echo "extensions.* layout OK."
}

rpc_smoke_load_local_fixture() {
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
  rpc_smoke_apply_migrations_after_watermark "$db_url"
  rpc_smoke_prove_extensions_layout "$db_url"
}

# Boot ephemeral PostGIS, load fixture, set RPC_SMOKE_DB_URL in the caller.
# Must NOT be called from command substitution — EXIT trap + container must live
# in the runner's shell. Escape URL skips docker.
# Usage: rpc_smoke_boot_local_postgis IMAGE CONTAINER_NAME [ESCAPE_URL]
rpc_smoke_boot_local_postgis() {
  local image="$1"
  local escape_url="${3:-}"
  local host_port
  # Globals used by cleanup trap (must outlive this function under set -u).
  RPC_SMOKE_CONTAINER_NAME="$2"
  RPC_SMOKE_DOCKER=""
  RPC_SMOKE_DB_URL=""

  if [[ -n "$escape_url" ]]; then
    RPC_SMOKE_DB_URL="$escape_url"
    return 0
  fi

  RPC_SMOKE_DOCKER="$(rpc_smoke_docker_bin)"
  if [[ -z "$RPC_SMOKE_DOCKER" ]]; then
    echo "--local requires Docker (postgis/postgis:17-3.5)." >&2
    echo "Or set a preloaded local DATABASE_URL escape hatch for this runner." >&2
    exit 1
  fi

  # Trap before run so a failed create/publish still cleans up.
  # INT/TERM must exit (EXIT then cleans once); a shared handler that only
  # cleans would let the readiness loop continue after Ctrl-C.
  rpc_smoke_cleanup_container() {
    # shellcheck disable=SC2086
    ${RPC_SMOKE_DOCKER:-docker} rm -f "${RPC_SMOKE_CONTAINER_NAME:-}" >/dev/null 2>&1 || true
  }
  trap rpc_smoke_cleanup_container EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM

  echo "Starting $image as $RPC_SMOKE_CONTAINER_NAME (ephemeral host port)…"
  # shellcheck disable=SC2086
  $RPC_SMOKE_DOCKER rm -f "$RPC_SMOKE_CONTAINER_NAME" >/dev/null 2>&1 || true
  # shellcheck disable=SC2086
  $RPC_SMOKE_DOCKER run -d --name "$RPC_SMOKE_CONTAINER_NAME" \
    -e POSTGRES_PASSWORD=postgres \
    -p 127.0.0.1::5432 \
    "$image" >/dev/null

  # shellcheck disable=SC2086
  host_port="$($RPC_SMOKE_DOCKER port "$RPC_SMOKE_CONTAINER_NAME" 5432/tcp | head -n1 | sed -E 's/.*:([0-9]+)$/\1/')"
  if [[ -z "$host_port" ]]; then
    echo "failed to resolve published host port for $RPC_SMOKE_CONTAINER_NAME" >&2
    exit 1
  fi
  echo "Published on 127.0.0.1:$host_port"

  RPC_SMOKE_DB_URL="postgresql://postgres:postgres@127.0.0.1:${host_port}/postgres"
  echo "Waiting for Postgres…"
  for _ in $(seq 1 60); do
    if psql "$RPC_SMOKE_DB_URL" -c 'select 1' >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
  if ! psql "$RPC_SMOKE_DB_URL" -c 'select 1' >/dev/null 2>&1; then
    echo "Postgres in $RPC_SMOKE_CONTAINER_NAME did not become ready." >&2
    exit 1
  fi

  rpc_smoke_load_local_fixture "$RPC_SMOKE_DB_URL"
}

rpc_smoke_refuse_search_smoke_url() {
  local db_url="$1"
  if [[ "${db_url}" == *"search_smoke"* ]] \
    || [[ -n "${SEARCH_RPC_SMOKE_DATABASE_URL:-}" && "$db_url" == "$SEARCH_RPC_SMOKE_DATABASE_URL" ]]; then
    echo "Refusing search_smoke / SEARCH_RPC_SMOKE_DATABASE_URL for writable SQL smoke (needs a throwaway local DB)." >&2
    exit 1
  fi
}

# Reject URLs that look local in authority but override via query/hostaddr.
# Accepts loopback hostnames and socket-only URLs (postgresql:///dbname).
rpc_smoke_url_dsn_looks_local() {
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
rpc_smoke_assert_connected_server_is_local() {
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

# Usage: rpc_smoke_guard_writable_url DB_URL [ALLOW_REMOTE]
# ALLOW_REMOTE=1 skips host/server checks (occupancy --live --allow-remote).
rpc_smoke_guard_writable_url() {
  local db_url="$1"
  local allow_remote="${2:-0}"
  rpc_smoke_refuse_search_smoke_url "$db_url"
  if [[ "$allow_remote" != "1" ]]; then
    rpc_smoke_url_dsn_looks_local "$db_url"
    rpc_smoke_assert_connected_server_is_local "$db_url"
  fi
}

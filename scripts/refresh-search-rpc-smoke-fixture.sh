#!/usr/bin/env bash
# Refresh supabase/tests/fixtures/search-rpc-smoke schema dumps from a live DB.
#
# Requires: pg_dump/psql matching the server major (Campy is Postgres 17),
# and DATABASE_URL (postgres owner / schema-read URL — not search_smoke).
#
# Does NOT write secrets. Does NOT touch live schema (read-only dumps).
# Writes MIGRATION_WATERMARK from live supabase_migrations.schema_migrations
# (prefer max(version) that has a matching file under supabase/migrations/)
# so --local can apply newer branch migrations on top.
#
# Keeps extensions.* qualified names (prod layout). Bootstrap installs
# pg_trgm/unaccent into schema extensions — do not rewrite to public.
#
# Usage:
#   DATABASE_URL='postgresql://…' ./scripts/refresh-search-rpc-smoke-fixture.sh

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

OUT="supabase/tests/fixtures/search-rpc-smoke"
MIG_DIR="supabase/migrations"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "DATABASE_URL is required (schema dump source)." >&2
  exit 1
fi

if ! command -v pg_dump >/dev/null 2>&1; then
  echo "pg_dump is required." >&2
  exit 1
fi

if ! command -v psql >/dev/null 2>&1; then
  echo "psql is required (to read schema_migrations watermark)." >&2
  exit 1
fi

mkdir -p "$OUT"

echo "Dumping private / search_private / public schemas…"
pg_dump "$DATABASE_URL" --schema-only --no-owner --no-acl --schema=private \
  -f "$TMP/private.sql"
pg_dump "$DATABASE_URL" --schema-only --no-owner --no-acl --schema=search_private \
  -f "$TMP/search_private.sql"
pg_dump "$DATABASE_URL" --schema-only --no-owner --no-acl --schema=public \
  -f "$TMP/public.sql"
pg_dump "$DATABASE_URL" --schema-only --no-owner --schema=public \
  -f "$TMP/public_with_acl.sql"

echo "Reading live schema_migrations versions…"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -Atc \
  "SELECT version FROM supabase_migrations.schema_migrations ORDER BY version" \
  > "$TMP/live_versions.txt"

python3 - "$TMP" "$OUT" "$MIG_DIR" <<'PY'
import re, sys
from pathlib import Path

tmp, out, mig_dir = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])

def adapt(src: Path, dst: Path) -> None:
    text = src.read_text()
    text = re.sub(r"^\\restrict .*$", "", text, flags=re.M)
    text = re.sub(r"^\\unrestrict .*$", "", text, flags=re.M)
    # Keep extensions.* as in prod — bootstrap installs trgm/unaccent there.
    text = text.replace("CREATE SCHEMA public;\n", "CREATE SCHEMA IF NOT EXISTS public;\n")
    dst.write_text(text)

adapt(tmp / "private.sql", out / "01_private.sql")
adapt(tmp / "search_private.sql", out / "02_search_private.sql")
adapt(tmp / "public.sql", out / "03_public.sql")

acl = (tmp / "public_with_acl.sql").read_text()
acl = re.sub(r"^\\restrict .*$", "", acl, flags=re.M)
acl = re.sub(r"^\\unrestrict .*$", "", acl, flags=re.M)
# Match grantee/grantor roles only (not object-name substrings).
skip_role = re.compile(
    r"\b(?:TO|FROM|FOR ROLE)\s+(?:supabase_admin|dashboard_user|"
    r"supabase_auth_admin|supabase_storage_admin|authenticator)\b"
)
# Parked (#129): overload present in live ACL dump but absent from schema dump.
skip_objects = re.compile(r"\bcampground_reviews_can_hide\b")

lines = [
    "-- Filtered ACLs from live public schema (+ search_private).",
    "-- Loader requires ON_ERROR_STOP=1 (no silent grant failures).",
    "-- skip campground_reviews_can_hide: ACL overload absent from schema dump",
    "-- (parked in #129; prefer cleanup migration over loader tolerance).",
]
for line in acl.splitlines():
    if not (
        line.startswith("GRANT ")
        or line.startswith("REVOKE ")
        or line.startswith("ALTER DEFAULT PRIVILEGES")
    ):
        continue
    if skip_role.search(line) or skip_objects.search(line):
        continue
    lines.append(line)

lines += [
    "GRANT USAGE ON SCHEMA search_private TO anon;",
    "GRANT USAGE ON SCHEMA search_private TO authenticated;",
    "GRANT USAGE ON SCHEMA search_private TO service_role;",
    "REVOKE ALL ON FUNCTION search_private.site_stay_is_free(uuid, date, date) FROM PUBLIC;",
    "GRANT ALL ON FUNCTION search_private.site_stay_is_free(uuid, date, date) TO anon;",
    "GRANT ALL ON FUNCTION search_private.site_stay_is_free(uuid, date, date) TO authenticated;",
    "GRANT ALL ON FUNCTION search_private.site_stay_is_free(uuid, date, date) TO service_role;",
]
(out / "04_grants.sql").write_text("\n".join(lines) + "\n")

# Watermark from live schema_migrations (not checkout filename max).
live_versions = [
    ln.strip()
    for ln in (tmp / "live_versions.txt").read_text().splitlines()
    if ln.strip()
]
if not live_versions:
    raise SystemExit("live schema_migrations returned no versions")

file_versions = set()
for p in mig_dir.glob("*.sql"):
    m = re.match(r"^(\d{14})_", p.name)
    if m:
        file_versions.add(m.group(1))
if not file_versions:
    raise SystemExit(f"no migration files under {mig_dir}")

live_max = max(live_versions)
if live_max in file_versions:
    watermark = live_max
else:
    inter = sorted(set(live_versions) & file_versions)
    if not inter:
        raise SystemExit(
            f"live tip {live_max} has no matching supabase/migrations file "
            "and no live∩repo intersection — sync migration history first"
        )
    watermark = inter[-1]
    print(
        f"NOTICE: live tip {live_max} has no matching migration file "
        f"(rename drift); watermark={watermark} (max live∩repo).",
        file=sys.stderr,
    )

(out / "MIGRATION_WATERMARK").write_text(watermark + "\n")
print(
    f"Wrote {out}/01_private.sql, 02_search_private.sql, 03_public.sql, "
    f"04_grants.sql, MIGRATION_WATERMARK={watermark} (live_max={live_max})"
)
PY

# Keep hand-maintained bootstrap + seed.
if [[ ! -f "$OUT/00_bootstrap.sql" ]]; then
  echo "missing $OUT/00_bootstrap.sql (hand-maintained)" >&2
  exit 1
fi
if [[ ! -f "$OUT/05_seed.sql" ]]; then
  echo "missing $OUT/05_seed.sql (hand-maintained)" >&2
  exit 1
fi

echo "Fixture schema refresh complete. Re-run: ./scripts/search-rpc-sort-smoke.sh --local"

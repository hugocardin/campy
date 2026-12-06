#!/usr/bin/env bash
# Refresh supabase/tests/fixtures/search-rpc-smoke schema dumps from a live DB.
#
# Requires: pg_dump/psql matching the server major (Campy is Postgres 17),
# and DATABASE_URL (postgres owner / schema-read URL — not search_smoke).
#
# Does NOT write secrets. Does NOT touch live schema (read-only dumps).
#
# Usage:
#   DATABASE_URL='postgresql://…' ./scripts/refresh-search-rpc-smoke-fixture.sh

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

OUT="supabase/tests/fixtures/search-rpc-smoke"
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

python3 - "$TMP" "$OUT" <<'PY'
import re, sys
from pathlib import Path

tmp, out = Path(sys.argv[1]), Path(sys.argv[2])

def adapt(src: Path, dst: Path) -> None:
    text = src.read_text()
    text = re.sub(r"^\\restrict .*$", "", text, flags=re.M)
    text = re.sub(r"^\\unrestrict .*$", "", text, flags=re.M)
    # Stock PostGIS CI image installs trgm/unaccent into public (not extensions).
    text = text.replace("extensions.gin_trgm_ops", "public.gin_trgm_ops")
    text = text.replace("extensions.unaccent", "public.unaccent")
    text = text.replace("OPERATOR(extensions.<%)", "OPERATOR(public.<%)")
    text = text.replace("extensions.word_similarity", "public.word_similarity")
    text = text.replace("CREATE SCHEMA public;\n", "CREATE SCHEMA IF NOT EXISTS public;\n")
    dst.write_text(text)

adapt(tmp / "private.sql", out / "01_private.sql")
adapt(tmp / "search_private.sql", out / "02_search_private.sql")
adapt(tmp / "public.sql", out / "03_public.sql")

acl = (tmp / "public_with_acl.sql").read_text()
acl = re.sub(r"^\\restrict .*$", "", acl, flags=re.M)
acl = re.sub(r"^\\unrestrict .*$", "", acl, flags=re.M)
skip = (
    "supabase_admin",
    "dashboard_user",
    "supabase_auth_admin",
    "supabase_storage_admin",
    "authenticator",
)
# Overloads sometimes present in live ACLs but absent from schema-only dump.
skip_objects = ("campground_reviews_can_hide",)

lines = [
    "-- Filtered ACLs from live public schema (+ search_private).",
    "-- Loader uses ON_ERROR_STOP off so rare missing-object GRANTs are non-fatal.",
]
for line in acl.splitlines():
    if not (
        line.startswith("GRANT ")
        or line.startswith("REVOKE ")
        or line.startswith("ALTER DEFAULT PRIVILEGES")
    ):
        continue
    if any(s in line for s in skip) or any(s in line for s in skip_objects):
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
print(f"Wrote {out}/01_private.sql, 02_search_private.sql, 03_public.sql, 04_grants.sql")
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

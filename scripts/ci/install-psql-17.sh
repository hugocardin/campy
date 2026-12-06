#!/usr/bin/env bash
# Install PostgreSQL 17 client from PGDG (matches Campy pg_dump 17 fixtures).
# Used by CI search-rpc-smoke jobs (#129).
set -euo pipefail

PGDG_KEY_FPR="B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8"
KEYRING="/usr/share/keyrings/postgresql.gpg"
LIST="/etc/apt/sources.list.d/pgdg.list"

sudo apt-get update -qq
sudo apt-get install -y -qq curl ca-certificates gnupg

TMP_KEY="$(mktemp)"
trap 'rm -f "$TMP_KEY"' EXIT
curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o "$TMP_KEY"

# Pin the well-known PGDG signing key fingerprint.
FPR="$(gpg --show-keys --with-colons "$TMP_KEY" | awk -F: '/^fpr:/ {print $10; exit}')"
if [[ "$FPR" != "$PGDG_KEY_FPR" ]]; then
  echo "PGDG key fingerprint mismatch: got ${FPR:-<empty>} want $PGDG_KEY_FPR" >&2
  exit 1
fi

sudo gpg --yes --dearmor -o "$KEYRING" "$TMP_KEY"
CODENAME="$(. /etc/os-release; echo "$VERSION_CODENAME")"
echo "deb [signed-by=$KEYRING] http://apt.postgresql.org/pub/repos/apt ${CODENAME}-pgdg main" \
  | sudo tee "$LIST" >/dev/null

sudo apt-get update -qq
sudo apt-get install -y -qq postgresql-client-17
psql --version

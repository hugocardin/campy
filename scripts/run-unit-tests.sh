#!/usr/bin/env bash
# Discover and run every *.test.ts file with the existing tsx --test harness.
# No hardcoded file list: newly added tests under the repo are picked up
# automatically (node_modules / .next / .git are skipped).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ ! -x "./node_modules/.bin/tsx" ]]; then
  echo "tsx is required (npm ci)." >&2
  exit 1
fi

mapfile -t files < <(
  find "$ROOT" \
    \( -path "$ROOT/node_modules" -o -path "$ROOT/.next" -o -path "$ROOT/.git" \) -prune -o \
    -name '*.test.ts' -print \
    | LC_ALL=C sort
)

if ((${#files[@]} == 0)); then
  echo "no *.test.ts files discovered" >&2
  exit 1
fi

echo "Discovered ${#files[@]} TypeScript test file(s)."
exec ./node_modules/.bin/tsx --test "${files[@]}"

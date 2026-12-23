#!/usr/bin/env bash
# Discover and run every *.test.ts file with the existing tsx --test harness.
# No hardcoded file list: newly added tests under the repo are picked up
# automatically (node_modules / .next / .git are skipped).
# Compatible with macOS stock Bash 3.2 (no mapfile). Extra args are forwarded
# to tsx --test (for example: npm test -- --test-name-pattern=...).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ ! -x "./node_modules/.bin/tsx" ]]; then
  echo "tsx is required (npm ci)." >&2
  exit 1
fi

files=()
while IFS= read -r f; do
  [[ -n "$f" ]] || continue
  files+=("$f")
done < <(
  find "$ROOT" \
    \( -path "$ROOT/node_modules" -o -path "$ROOT/.next" -o -path "$ROOT/.git" \) -prune -o \
    -type f -name '*.test.ts' -print \
    | LC_ALL=C sort
)

if [[ ${#files[@]} -eq 0 ]]; then
  echo "no *.test.ts files discovered" >&2
  exit 1
fi

echo "Discovered ${#files[@]} TypeScript test file(s)."
# Flags must precede file paths; tsx treats trailing args as test files.
exec ./node_modules/.bin/tsx --test "$@" "${files[@]}"

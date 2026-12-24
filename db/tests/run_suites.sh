#!/usr/bin/env bash
# Runs every db/tests/test_*.sql against $DATABASE_URL and reports all failures,
# not just the first. Needs a database with the schema applied and no data:
# test_round_config_seed and test_keep_an_active_admin refuse to run otherwise.
# Each suite rolls back, so order doesn't matter.
#
# Writes $OUT_DIR/summary.md (rows for a "| Step | Result |" table).
set -uo pipefail
: "${DATABASE_URL:?set DATABASE_URL to a postgres connection string}"
OUT_DIR="${OUT_DIR:-$(mktemp -d)}"
mkdir -p "$OUT_DIR"
: >"$OUT_DIR/summary.md"

shopt -s nullglob
suites=("$(dirname "$0")"/test_*.sql)
if [ "${#suites[@]}" -eq 0 ]; then
  echo "no suites found" >&2
  exit 1
fi

failed=0
for f in "${suites[@]}"; do
  name="$(basename "$f" .sql)"
  echo "== $name"
  if psql -X "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"; then
    echo "| $name | ✅ pass |" >>"$OUT_DIR/summary.md"
  else
    echo "::error::$name failed"
    echo "| $name | ❌ fail |" >>"$OUT_DIR/summary.md"
    failed=$((failed + 1))
  fi
done

echo "${#suites[@]} suites, $failed failed"
[ "$failed" -eq 0 ]

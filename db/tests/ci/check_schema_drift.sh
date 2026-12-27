#!/usr/bin/env bash
# ===========================================================================
# Schema drift check: does db/schema.sql describe the same database that
# replaying db/migrations produces?
#
# schema.sql is kept as a mirror of the migrations (the "dual-schema rule": a
# fresh build and a migrated database must land on the same end state). This
# builds one database each way on the same server and compares their structural
# fingerprints (db/tests/ci/schema_fingerprint.sql). Any difference is drift.
#
#   ADMIN_URL=postgresql://postgres:pw@localhost:5432/postgres \
#     bash db/tests/ci/check_schema_drift.sh
#
# ADMIN_URL must point at a database the role can connect to and have
# CREATEDB; the check creates and drops its own two databases next to it.
#
# Why the migrated build starts from an old schema.sql, not an empty database:
# migrations 001-006 were written against an existing schema and were never
# meant to build one — 001 alters `cycles` in its first statement. They arrived
# in commit 6b6ccc2 already folded into that commit's schema.sql, and 002 is not
# re-runnable (a bare CREATE POLICY). So the migrated build is:
#
#     schema.sql as of $BASELINE_COMMIT          (includes 001-006)
#   + every migration that did NOT exist in that commit, in filename order
#
# which is how the live database got here too: those six were applied by hand,
# and db/migrate.sh baselined them. Requires git history for $BASELINE_COMMIT
# (CI checks out with fetch-depth: 0).
#
# Output (in $OUT_DIR, default a temp dir): from_schema.txt, from_migrations.txt,
# drift.diff, function_bodies.diff, and summary.md for the job summary.
# Exit 0 when identical, 1 on drift, 2 when a build itself fails.
# ===========================================================================
set -uo pipefail

BASELINE_COMMIT=6b6ccc2
: "${ADMIN_URL:?set ADMIN_URL to a postgres connection string}"
OUT_DIR="${OUT_DIR:-$(mktemp -d)}"
mkdir -p "$OUT_DIR"

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$ROOT"

DB_SCHEMA=drift_from_schema
DB_MIGRATED=drift_from_migrations

# Swap the database name at the end of ADMIN_URL.
url_for() { printf '%s/%s' "${ADMIN_URL%/*}" "$1"; }

psql_q() { psql -X -q -v ON_ERROR_STOP=1 "$@"; }

fresh_db() {
  psql_q "$ADMIN_URL" -c "drop database if exists $1" -c "create database $1" >/dev/null
}

apply() { # db file label
  if ! psql_q "$(url_for "$1")" -f "$2" >"$OUT_DIR/apply.log" 2>&1; then
    echo "::error::building $1 failed while applying $3"
    grep -m5 -E 'ERROR|FATAL' "$OUT_DIR/apply.log" || tail -5 "$OUT_DIR/apply.log"
    exit 2
  fi
}

# Refuse here what the real run would refuse after the merge.
bash db/migrate.sh check || exit 2

echo "== Building $DB_SCHEMA from db/schema.sql"
fresh_db "$DB_SCHEMA"
apply "$DB_SCHEMA" db/tests/ci/00_auth_shim.sql "00_auth_shim.sql"
apply "$DB_SCHEMA" db/tests/ci/01_grants.sql "01_grants.sql"
apply "$DB_SCHEMA" db/schema.sql "db/schema.sql"

echo "== Building $DB_MIGRATED from schema.sql@$BASELINE_COMMIT + later migrations"
if ! git cat-file -e "$BASELINE_COMMIT:db/schema.sql" 2>/dev/null; then
  echo "::error::commit $BASELINE_COMMIT is not available — check out with full history (fetch-depth: 0)"
  exit 2
fi
git show "$BASELINE_COMMIT:db/schema.sql" >"$OUT_DIR/baseline_schema.sql"
folded="$(git ls-tree --name-only "$BASELINE_COMMIT" db/migrations/ | xargs -n1 basename | LC_ALL=C sort)"

fresh_db "$DB_MIGRATED"
apply "$DB_MIGRATED" db/tests/ci/00_auth_shim.sql "00_auth_shim.sql"
apply "$DB_MIGRATED" db/tests/ci/01_grants.sql "01_grants.sql"
apply "$DB_MIGRATED" "$OUT_DIR/baseline_schema.sql" "schema.sql@$BASELINE_COMMIT"
replayed=0
for f in $(ls db/migrations/*.sql | LC_ALL=C sort); do
  if grep -qxF "$(basename "$f")" <<<"$folded"; then continue; fi
  apply "$DB_MIGRATED" "$f" "$f"
  replayed=$((replayed + 1))
done
echo "   folded into baseline: $(echo "$folded" | wc -l | tr -d ' '), replayed: $replayed"

echo "== Fingerprinting"
psql -X -At -v ON_ERROR_STOP=1 "$(url_for "$DB_SCHEMA")" -f db/tests/ci/schema_fingerprint.sql >"$OUT_DIR/from_schema.txt"
psql -X -At -v ON_ERROR_STOP=1 "$(url_for "$DB_MIGRATED")" -f db/tests/ci/schema_fingerprint.sql >"$OUT_DIR/from_migrations.txt"

diff -u --label "db/schema.sql" --label "migrations (schema.sql@$BASELINE_COMMIT + $replayed)" \
  "$OUT_DIR/from_schema.txt" "$OUT_DIR/from_migrations.txt" >"$OUT_DIR/drift.diff"
status=$?

# For every function whose body hash differs, show the two real definitions:
# a hash says *that* they differ, the definitions say how.
: >"$OUT_DIR/function_bodies.diff"
for sig in $(grep -E '^[-+]function-body ' "$OUT_DIR/drift.diff" | sed -E 's/^[-+]function-body ([^ ]+\(.*\)) md5=.*/\1/' | tr ' ' '\001' | LC_ALL=C sort -u); do
  sig="${sig//$'\001'/ }"
  name="${sig%%(*}"
  args="${sig#*(}"; args="${args%)}"
  q="select pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = '$name'
       and pg_get_function_identity_arguments(p.oid) = '$args'"
  psql -X -At "$(url_for "$DB_SCHEMA")" -c "$q" >"$OUT_DIR/fn_a.sql"
  psql -X -At "$(url_for "$DB_MIGRATED")" -c "$q" >"$OUT_DIR/fn_b.sql"
  diff -u --label "schema.sql: $sig" --label "migrations: $sig" \
    "$OUT_DIR/fn_a.sql" "$OUT_DIR/fn_b.sql" >>"$OUT_DIR/function_bodies.diff"
done

# Summary: count differing facts by kind (the first word of each line).
{
  if [ "$status" -eq 0 ]; then
    echo "No drift: db/schema.sql matches the migrated schema ($(wc -l <"$OUT_DIR/from_schema.txt" | tr -d ' ') facts compared)."
  else
    echo "**Drift found.** \`-\` lines exist only in db/schema.sql, \`+\` lines only in the migrated database."
    echo ""
    echo "| Kind | Only in schema.sql | Only in migrations |"
    echo "|---|---|---|"
    for kind in $(grep -E '^[-+][a-z]' "$OUT_DIR/drift.diff" | grep -vE '^(---|\+\+\+)' | sed -E 's/^[-+]([a-z-]+).*/\1/' | LC_ALL=C sort -u); do
      a=$(grep -cE "^-$kind " "$OUT_DIR/drift.diff")
      b=$(grep -cE "^\+$kind " "$OUT_DIR/drift.diff")
      echo "| $kind | $a | $b |"
    done
  fi
} >"$OUT_DIR/summary.md"

cat "$OUT_DIR/summary.md"
if [ "$status" -ne 0 ]; then
  echo ""
  echo "== Structural diff"
  cat "$OUT_DIR/drift.diff"
  if [ -s "$OUT_DIR/function_bodies.diff" ]; then
    echo ""
    echo "== Function bodies that differ"
    cat "$OUT_DIR/function_bodies.diff"
  fi
  exit 1
fi

#!/usr/bin/env bash
# ===========================================================================
# Migration runner for db/migrations/*.sql.
#
# Applies every migration file that has not yet been recorded in the
# public.schema_migrations tracking table, in filename order, each one atomic
# together with its bookkeeping row. Designed to run against the live Supabase
# database from CI (see .github/workflows/db-migrate.yml) or locally.
#
#   DATABASE_URL=... ./db/migrate.sh plan       # list pending, change nothing
#   DATABASE_URL=... ./db/migrate.sh apply      # apply pending migrations
#   DATABASE_URL=... ./db/migrate.sh baseline    # record all files as applied,
#                                                #   WITHOUT running them
#
# Baseline exists for the one-time cutover: migrations 001..NNN were applied by
# hand in the Supabase SQL editor before this runner existed, so they must be
# marked applied (never re-run) the first time the tracking table is created.
#
# Safety model:
#   * ON_ERROR_STOP everywhere — the first error aborts the run non-zero.
#   * A file that carries its own begin/commit owns its transaction; the
#     tracking insert commits immediately after it. A file without transaction
#     control is wrapped in begin/commit together with its tracking insert, so
#     it is all-or-nothing. (No migration uses CREATE INDEX CONCURRENTLY, which
#     would be the one thing that cannot run inside a transaction.)
#   * Drift detection: if an already-applied migration's file contents no longer
#     match the checksum recorded when it was applied, the run aborts. Edit-in-
#     place of an applied migration is a mistake; write a new migration instead.
#   * The workflow serializes runs with a concurrency group; nothing here holds
#     a cross-session lock.
# ===========================================================================
set -euo pipefail

MODE="${1:-plan}"
# baseline only: the highest migration number to record as already-applied
# (inclusive). Later migrations stay pending so 'apply' runs them for real. Give
# the leading number, e.g. "037". Also settable via BASELINE_THROUGH. Empty =
# baseline every untracked file.
THROUGH="${2:-${BASELINE_THROUGH:-}}"
MIG_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/migrations" && pwd)"
ACTOR="${MIGRATION_ACTOR:-${GITHUB_ACTOR:-$(whoami)}}"

if [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR: DATABASE_URL is not set." >&2
  exit 2
fi
case "$MODE" in plan|apply|baseline) ;; *)
  echo "ERROR: unknown mode '$MODE' (expected plan | apply | baseline)." >&2
  exit 2 ;;
esac

# Leading numeric prefix of a migration filename, base-10 (037 -> 37).
mig_num() { local n="${1%%_*}"; echo $((10#$n)); }
if [ -n "$THROUGH" ]; then
  case "$THROUGH" in *[!0-9]*) THROUGH="${THROUGH%%_*}" ;; esac  # accept "037" or "037_name"
  THROUGH_NUM=$((10#$THROUGH))
fi

# GitHub Actions job summary. Lines are collected and flushed to the rendered
# summary panel ($GITHUB_STEP_SUMMARY) on exit — including error exits — so the
# run page shows what happened without scrolling the raw log. No-op locally.
SUMMARY_MD=""
sm() { SUMMARY_MD="${SUMMARY_MD}$1"$'\n'; }
flush_summary() {
  [ -n "${GITHUB_STEP_SUMMARY:-}" ] && [ -n "$SUMMARY_MD" ] && printf '%s' "$SUMMARY_MD" >> "$GITHUB_STEP_SUMMARY"
  return 0
}
trap flush_summary EXIT
sm "### DB migrations — \`$MODE\`"

psql_do() { psql "$DATABASE_URL" -v ON_ERROR_STOP=1 "$@"; }

# Portable md5 of a file -> lowercase hex, no filename.
checksum() {
  if command -v md5sum >/dev/null 2>&1; then md5sum "$1" | awk '{print $1}';
  else md5 -q "$1"; fi
}

# ---------------------------------------------------------------------------
# 1. Ensure the tracking table exists. RLS is enabled with no policies so the
#    anon / authenticated keys can never read or write it (repo governance:
#    every table in a public schema must be RLS-gated). The migration role that
#    owns it bypasses RLS, which is all this runner needs.
# ---------------------------------------------------------------------------
psql_do -q <<'SQL'
create table if not exists public.schema_migrations (
  version    text primary key,
  filename   text not null,
  checksum   text not null,
  applied_at timestamptz not null default now(),
  applied_by text
);
alter table public.schema_migrations enable row level security;
SQL

# ---------------------------------------------------------------------------
# 2. Load applied versions + checksums as "version|checksum" lines. (Kept as a
#    newline string rather than an associative array so the script also runs on
#    the bash 3.2 that ships with macOS.)
# ---------------------------------------------------------------------------
APPLIED_LINES="$(psql_do -Atc "select version || '|' || checksum from public.schema_migrations")"
APPLIED_COUNT=0
[ -n "$APPLIED_LINES" ] && APPLIED_COUNT="$(printf '%s\n' "$APPLIED_LINES" | grep -c '|')"

# Echo the recorded checksum for a version, or nothing if it is not applied.
applied_checksum() { printf '%s\n' "$APPLIED_LINES" | awk -F'|' -v v="$1" '$1==v{print $2; exit}'; }

# ---------------------------------------------------------------------------
# 3. Walk the migration files in order; detect drift; collect the pending list.
# ---------------------------------------------------------------------------
shopt -s nullglob
FILES=("$MIG_DIR"/*.sql)
IFS=$'\n' FILES=($(printf '%s\n' "${FILES[@]}" | sort)); unset IFS

PENDING=()
for f in "${FILES[@]}"; do
  base="$(basename "$f")"
  ver="${base%.sql}"
  sum="$(checksum "$f")"
  recorded="$(applied_checksum "$ver")"
  if [ -n "$recorded" ]; then
    if [ "$recorded" != "$sum" ]; then
      echo "ERROR: drift — applied migration '$ver' no longer matches its file." >&2
      echo "       recorded checksum $recorded, file checksum $sum." >&2
      echo "       Do not edit an applied migration; add a new one instead." >&2
      sm "❌ **Drift detected** — applied migration \`$ver\` no longer matches its file."
      sm ""
      sm "Do not edit an applied migration; add a new one instead."
      exit 1
    fi
  else
    PENDING+=("$f")
  fi
done

# Applied rows with no corresponding file (a migration was deleted) — warn only.
if [ -n "$APPLIED_LINES" ]; then
  while IFS='|' read -r ver _; do
    [ -z "$ver" ] && continue
    [ -f "$MIG_DIR/$ver.sql" ] || echo "WARNING: applied migration '$ver' has no file in db/migrations/." >&2
  done <<EOF
$APPLIED_LINES
EOF
fi

# ---------------------------------------------------------------------------
# 4. Plan — always printed.
# ---------------------------------------------------------------------------
echo "== migration plan =="
echo "database : $(psql_do -Atc "select current_database() || ' @ ' || inet_server_addr()" 2>/dev/null || echo '(unknown)')"
echo "applied  : ${APPLIED_COUNT} migration(s) already recorded"
sm "- **Database:** \`$(psql_do -Atc "select current_database()" 2>/dev/null || echo unknown)\`"
sm "- **Already applied:** ${APPLIED_COUNT}"
if [ "${#PENDING[@]}" -eq 0 ]; then
  echo "pending  : none — database is up to date"
  sm "- **Pending:** none — database is up to date ✅"
else
  echo "pending  : ${#PENDING[@]} migration(s), in order:"
  # Only list the pending files in plan mode; apply/baseline print their own
  # action list below, so listing pending here too would just duplicate it.
  [ "$MODE" = "plan" ] && sm "- **Pending (${#PENDING[@]}):**"
  for f in "${PENDING[@]}"; do
    echo "           - $(basename "$f")"
    [ "$MODE" = "plan" ] && sm "  - \`$(basename "$f")\`"
  done
fi

# ---------------------------------------------------------------------------
# 5. baseline — record every not-yet-recorded file as applied, run nothing.
# ---------------------------------------------------------------------------
if [ "$MODE" = "baseline" ]; then
  # Restrict to files at or below the --through bound, if given.
  TO_BASELINE=()
  for f in "${PENDING[@]}"; do
    if [ -n "$THROUGH" ] && [ "$(mig_num "$(basename "$f")")" -gt "$THROUGH_NUM" ]; then
      continue
    fi
    TO_BASELINE+=("$f")
  done
  if [ -n "$THROUGH" ]; then
    echo "== baseline bound: through migration $THROUGH (later migrations stay pending) =="
  fi
  if [ "${#TO_BASELINE[@]}" -eq 0 ]; then
    echo "== baseline: nothing to record =="
    sm "- Nothing to baseline — no untracked migrations at or below the bound."
    exit 0
  fi
  echo "== baseline: recording ${#TO_BASELINE[@]} migration(s) as applied WITHOUT running them =="
  [ -n "$THROUGH" ] && sm "- **Bound:** through \`$THROUGH\` (later migrations stay pending)"
  sm "- **Recorded as applied (not run): ${#TO_BASELINE[@]}**"
  for f in "${TO_BASELINE[@]}"; do
    base="$(basename "$f")"; ver="${base%.sql}"; sum="$(checksum "$f")"
    psql_do -q -c "insert into public.schema_migrations(version, filename, checksum, applied_by)
                   values ('$ver', '$base', '$sum', '$ACTOR|baseline')"
    echo "  baselined $base"
    sm "  - \`$base\`"
  done
  echo "== baseline complete =="
  sm "- ✅ Baseline complete."
  if [ -n "$THROUGH" ]; then
    echo "   remaining pending will run on the next 'apply'."
    sm "- Remaining pending migrations will run on the next \`apply\`."
  fi
  exit 0
fi

# ---------------------------------------------------------------------------
# 6. plan — stop here without touching the database further.
# ---------------------------------------------------------------------------
if [ "$MODE" = "plan" ]; then exit 0; fi
if [ "${#PENDING[@]}" -eq 0 ]; then sm "- Nothing to apply — database is up to date ✅"; exit 0; fi

# ---------------------------------------------------------------------------
# 7. apply — run each pending migration, atomic with its tracking row.
# ---------------------------------------------------------------------------
echo "== applying ${#PENDING[@]} migration(s) =="
sm "- **Applying ${#PENDING[@]} migration(s):**"
has_txn_control() { grep -iqE '^[[:space:]]*(begin|start[[:space:]]+transaction|commit|rollback)[[:space:]]*;' "$1"; }

for f in "${PENDING[@]}"; do
  base="$(basename "$f")"; ver="${base%.sql}"; sum="$(checksum "$f")"
  echo "  applying $base ..."
  bundle="$(mktemp)"
  track="insert into public.schema_migrations(version, filename, checksum, applied_by) values ('$ver', '$base', '$sum', '$ACTOR');"
  if has_txn_control "$f"; then
    # File manages its own transaction; commit tracking right after it.
    { cat "$f"; printf '\n%s\n' "$track"; } > "$bundle"
  else
    # Wrap file + tracking in one transaction so it is all-or-nothing.
    { printf 'begin;\n'; cat "$f"; printf '\n%s\ncommit;\n' "$track"; } > "$bundle"
  fi
  # If a migration fails, ON_ERROR_STOP aborts the run; record which one in the
  # summary before the EXIT trap flushes it.
  if ! psql_do -q -f "$bundle"; then
    rm -f "$bundle"
    sm "  - ❌ \`$base\` — failed (aborted here; earlier migrations in this run are committed)"
    exit 1
  fi
  rm -f "$bundle"
  echo "  ok $base"
  sm "  - ✅ \`$base\`"
done

echo "== apply complete: ${#PENDING[@]} migration(s) applied =="
sm "- ✅ **Apply complete: ${#PENDING[@]} migration(s) applied.**"

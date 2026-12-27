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
#   ./db/migrate.sh check                       # check every file's transaction,
#                                                #   no database needed (CI)
#
# Baseline exists for the one-time cutover: migrations 001..NNN were applied by
# hand in the Supabase SQL editor before this runner existed, so they must be
# marked applied (never re-run) the first time the tracking table is created.
#
# Safety model:
#   * ON_ERROR_STOP everywhere — the first error aborts the run non-zero.
#   * A migration and its tracking row commit together or not at all, even if the
#     run is killed halfway. A file is either one begin; ... commit; or has no
#     transaction control and gets wrapped; anything else is refused. (So no
#     CREATE INDEX CONCURRENTLY, which cannot run inside a transaction.)
#   * The tracking row goes in first, so a second run at the same moment waits for
#     the first to finish, instead of applying the same migration twice.
#   * This repository is public, and so are its Actions logs. Errors are terse and
#     query results dropped, because Postgres's error detail quotes the failing
#     row: an applicant's name, email and answers.
#   * Drift detection: if an already-applied migration's file contents no longer
#     match the checksum recorded when it was applied, the run aborts. Edit-in-
#     place of an applied migration is a mistake; write a new migration instead.
#   * Out-of-order detection: a pending migration that sorts BELOW the highest
#     applied one means every migration after it already ran. 'apply' refuses;
#     'plan' reports it; 'baseline' allows it, since recording such files is
#     what baseline is for. Override a refusal with ALLOW_OUT_OF_ORDER=1 only
#     when the migration is genuinely independent of everything that followed.
#
# Reading the output: 'position' is the state you want, not 'applied'. The count
# is a cardinal and reads like an ordinal -- filenames carry duplicate numbers
# (036, 037) and a gap at 048, so "54 applied" has never meant "through 054".
# 'recent' names who applied the last few and when, because migrations also reach
# the database from outside this runner; no single caller's run history is the
# ledger, only public.schema_migrations is.
#
# Naming new migrations: use a UTC timestamp prefix, YYYYMMDDHHMMSS_description
# .sql (e.g. 20260904214600_add_widget_table.sql). Lexicographic order equals
# chronological order, which is what the apply order relies on, and two branches
# cannot collide the way sequential integers do -- every duplicate number and the
# 048 gap in this directory came from parallel branches each taking "the next
# number". Digits sort before '2', so the existing 0NN_ files keep their place
# ahead of timestamped ones. Do NOT renumber anything already applied: `version`
# is the filename stem and the primary key of the tracking table, so renaming an
# applied migration orphans its row and makes the file look pending.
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

# Statements that open or close a transaction, one per line.
TXN_LINE='^[[:space:]]*(begin|start[[:space:]]+transaction|commit|rollback)[[:space:]]*;'
has_txn_control() { grep -iqE "$TXN_LINE" "$1"; }

# True when a file is exactly one transaction: 'begin;' first, 'commit;' last,
# nothing outside them and no other in between.
is_one_transaction() {
  local code edge='[[:space:]]*;[[:space:]]*(--.*)?$'
  code="$(grep -vE '^[[:space:]]*(--.*)?$' "$1" || true)"
  [ "$(grep -icE "$TXN_LINE" <<<"$code")" = 2 ] &&
    grep -iqE "^[[:space:]]*begin$edge" <<<"${code%%$'\n'*}" &&
    grep -iqE "^[[:space:]]*commit$edge" <<<"${code##*$'\n'}"
}

# Whether 'apply' can record this file in the same transaction as its changes.
can_apply() { ! has_txn_control "$1" || is_one_transaction "$1"; }

if [ "$MODE" = "check" ]; then
  bad=0
  # The 0NN_ files were applied long ago, and two of them predate this rule.
  for f in "$MIG_DIR"/[1-9]*.sql; do
    can_apply "$f" && continue
    echo "::error::$(basename "$f") must be one transaction: 'begin;' first and 'commit;' last, or neither."
    bad=1
  done
  [ "$bad" -eq 0 ] && echo "Every migration is a single transaction."
  exit "$bad"
fi

if [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR: DATABASE_URL is not set." >&2
  exit 2
fi
case "$MODE" in plan|apply|baseline) ;; *)
  echo "ERROR: unknown mode '$MODE' (expected plan | apply | baseline | check)." >&2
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

# -X: a local ~/.psqlrc must not change this. Terse: see "Safety model".
psql_do() { psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -v VERBOSITY=terse "$@"; }

# True when $1 sorts strictly before $2, using the same `sort` that orders the
# migration list — so "below the high-water mark" means the same thing here as it
# does to the apply loop, regardless of locale.
sorts_before() {
  [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort | head -n1)" = "$1" ]
}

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

# The highest applied version in apply order — the database's *position*, which a
# bare count cannot express: filenames carry duplicate numbers (036, 037) and a
# gap at 048, so "54 applied" has never meant "through 054".
HIGH_WATER=""
[ -n "$APPLIED_LINES" ] && HIGH_WATER="$(printf '%s\n' "$APPLIED_LINES" | awk -F'|' '{print $1}' | sort | tail -n1)"

# Who applied the most recent migrations, and when. Migrations reach this database
# from more than one place -- this workflow, and migrate.sh run by hand -- so no
# single caller's run history is the ledger. The table is.
RECENT=""
RECENT="$(psql_do -Atc "select version || '|' || to_char(applied_at, 'YYYY-MM-DD HH24:MI') || '|' || coalesce(applied_by, '?') from public.schema_migrations order by applied_at desc, version desc limit 5" 2>/dev/null)" || RECENT=""

# ---------------------------------------------------------------------------
# 3. Walk the migration files in order; detect drift; collect the pending list.
# ---------------------------------------------------------------------------
shopt -s nullglob
FILES=("$MIG_DIR"/*.sql)
IFS=$'\n' FILES=($(printf '%s\n' "${FILES[@]}" | sort)); unset IFS

PENDING=()
GAPS=()
ORPHANS=()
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
    # A pending file that sorts BELOW the high-water mark means later migrations
    # already ran and this one never did. Applying it now would run it out of
    # order, against a schema its author never saw.
    if [ -n "$HIGH_WATER" ] && sorts_before "$ver" "$HIGH_WATER"; then
      GAPS+=("$base")
    fi
  fi
done

# Applied rows with no corresponding file (renamed, deleted, or squashed away).
# A warning, not an error: renaming a not-yet-applied migration is normal during
# review, and a future baseline squash would orphan every row at once. But it has
# to be VISIBLE -- previously this only reached stderr, never the summary panel.
if [ -n "$APPLIED_LINES" ]; then
  while IFS='|' read -r ver _; do
    [ -z "$ver" ] && continue
    [ -f "$MIG_DIR/$ver.sql" ] || ORPHANS+=("$ver")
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
echo "position : ${HIGH_WATER:-(nothing applied yet)}"
sm "- **Database:** \`$(psql_do -Atc "select current_database()" 2>/dev/null || echo unknown)\`"
sm "- **Already applied:** ${APPLIED_COUNT}"
sm "- **Position (latest applied):** \`${HIGH_WATER:-none}\`"

# Out-of-order state. Printed in every mode; fatal only for 'apply' (below).
if [ "${#GAPS[@]}" -gt 0 ]; then
  echo "GAPS     : ${#GAPS[@]} migration(s) sort BELOW ${HIGH_WATER} but were never applied:"
  sm ""
  sm "> **⚠️ Out of order: ${#GAPS[@]} migration(s) below the high-water mark were never applied.**"
  sm ">"
  for g in "${GAPS[@]}"; do
    echo "           - $g"
    sm "> - \`$g\`"
  done
fi

if [ "${#ORPHANS[@]}" -gt 0 ]; then
  echo "orphans  : ${#ORPHANS[@]} recorded version(s) have no file in db/migrations/:"
  sm ""
  sm "> **Note: ${#ORPHANS[@]} recorded version(s) have no file** (renamed, deleted, or squashed)."
  sm ">"
  for o in "${ORPHANS[@]}"; do
    echo "           - $o"
    sm "> - \`$o\`"
  done
fi

# Provenance. Migrations also arrive from outside this workflow; without this the
# run log looks authoritative when it is only one of several writers.
if [ -n "$RECENT" ]; then
  echo "recent   :"
  sm ""
  sm "**Most recently applied**"
  sm ""
  sm "| Migration | Applied at (UTC) | By |"
  sm "|---|---|---|"
  while IFS='|' read -r rv rt rb; do
    [ -z "$rv" ] && continue
    printf '           %-38s %s  %s\n' "$rv" "$rt" "$rb"
    sm "| \`$rv\` | $rt | $rb |"
  done <<EOF
$RECENT
EOF
  sm ""
fi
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
# 6b. Refuse to apply out of order.
#
# A pending migration below the high-water mark would run against a schema its
# author never saw — every later migration has already landed. That is almost
# always a mistake (a branch merged after its number was overtaken, or a file
# restored from an old branch), and it is exactly the state a bare "N applied"
# count cannot show. Fatal here; 'plan' only reports it, and 'baseline' is
# allowed to record such files, since that is what baseline is for.
#
# Override with ALLOW_OUT_OF_ORDER=1 when the migration is genuinely independent
# of everything after it — and say so in the PR that adds it.
# ---------------------------------------------------------------------------
if [ "${#GAPS[@]}" -gt 0 ] && [ -z "${ALLOW_OUT_OF_ORDER:-}" ]; then
  echo "ERROR: refusing to apply out of order." >&2
  echo "       ${#GAPS[@]} pending migration(s) sort below the high-water mark ${HIGH_WATER}:" >&2
  for g in "${GAPS[@]}"; do echo "         - $g" >&2; done
  echo "       Every migration after these has already been applied." >&2
  echo "       Renumber them above ${HIGH_WATER}, or set ALLOW_OUT_OF_ORDER=1 if they are" >&2
  echo "       genuinely independent of everything that followed." >&2
  if [ "${#ORPHANS[@]}" -gt 0 ]; then
    echo "       NOTE: ${#ORPHANS[@]} recorded version(s) have no file, and one may be the" >&2
    echo "       high-water mark. If an applied migration was renamed, its new name reads as" >&2
    echo "       out of order. Restore the original filename rather than overriding." >&2
  fi
  sm ""
  sm "❌ **Refusing to apply out of order** — ${#GAPS[@]} pending migration(s) sort below \`${HIGH_WATER}\`, which is already applied."
  sm ""
  sm "Renumber them above \`${HIGH_WATER}\`, or set \`ALLOW_OUT_OF_ORDER=1\` if they are genuinely independent of everything that followed."
  if [ "${#ORPHANS[@]}" -gt 0 ]; then
    sm ""
    sm "**Note:** ${#ORPHANS[@]} recorded version(s) have no file. If an applied migration was renamed, its new name reads as out of order — restore the original filename rather than overriding."
  fi
  exit 1
fi
if [ "${#GAPS[@]}" -gt 0 ]; then
  echo "WARNING: applying ${#GAPS[@]} out-of-order migration(s) — ALLOW_OUT_OF_ORDER is set." >&2
  sm "- ⚠️ Applying ${#GAPS[@]} out-of-order migration(s) — \`ALLOW_OUT_OF_ORDER\` was set."
fi

# ---------------------------------------------------------------------------
# 7. apply — run each pending migration, atomic with its tracking row.
# ---------------------------------------------------------------------------
echo "== applying ${#PENDING[@]} migration(s) =="
sm "- **Applying ${#PENDING[@]} migration(s):**"

# Before touching anything: a file refused halfway through would strand the rest.
for f in "${PENDING[@]}"; do
  can_apply "$f" && continue
  base="$(basename "$f")"
  echo "ERROR: $base must be one transaction: 'begin;' first and 'commit;' last, or neither." >&2
  sm "  - ❌ \`$base\` — refused: not a single transaction. Nothing was applied."
  exit 1
done

for f in "${PENDING[@]}"; do
  base="$(basename "$f")"; ver="${base%.sql}"; sum="$(checksum "$f")"
  echo "  applying $base ..."
  bundle="$(mktemp)"
  track="insert into public.schema_migrations(version, filename, checksum, applied_by) values ('$ver', '$base', '$sum', '$ACTOR');"
  if has_txn_control "$f"; then
    # The file's own transaction: record it straight after its 'begin;'.
    awk -v track="$track" '{ print } !done && tolower($0) ~ /^[[:space:]]*begin[[:space:]]*;/ { print track; done = 1 }' "$f" > "$bundle"
  else
    # Wrap file + tracking in one transaction so it is all-or-nothing.
    { printf 'begin;\n%s\n' "$track"; cat "$f"; printf '\ncommit;\n'; } > "$bundle"
  fi
  # If a migration fails, ON_ERROR_STOP aborts the run; record which one in the
  # summary before the EXIT trap flushes it.
  if ! psql_do -q -o /dev/null -f "$bundle"; then
    rm -f "$bundle"
    sm "  - ❌ \`$base\` — failed and rolled back (aborted here; earlier migrations in this run are committed)"
    exit 1
  fi
  rm -f "$bundle"
  echo "  ok $base"
  sm "  - ✅ \`$base\`"
done

echo "== apply complete: ${#PENDING[@]} migration(s) applied =="
sm "- ✅ **Apply complete: ${#PENDING[@]} migration(s) applied.**"

#!/usr/bin/env bash
# ===========================================================================
# Phase 0 of the 'advanced' status cleanup: does the value exist in the data?
#
#   DATABASE_URL=... db/scripts/advanced_status_audit.sh
#
# READ ONLY. Every statement runs inside a `read only` transaction, so this
# cannot write even if edited carelessly. Safe to point at production.
#
# Why this gates everything
# -------------------------
# `application_status` carries a value, 'advanced', that no code path writes.
# The advance RPCs hardcode 'in_progress', withdrawal writes 'withdrawn', and
# /api/deliberation/status now accepts only 'accepted' or 'rejected'. Removing
# the value from the enum means recreating the type and rewriting three
# columns, which is only worth doing if the data is clean.
#
# The decisive column is not applications.status — it is application_events.
# That table is append-only, enforced by trg_prevent_audit_mutation, which
# raises on any UPDATE. So:
#
#   * 'advanced' in applications only   -> backfillable; the enum can go.
#   * 'advanced' in application_events  -> a backfill would mean disabling the
#                                          audit guarantee and rewriting history
#                                          to erase something that really
#                                          happened. Keep the enum value and
#                                          document it as historical instead.
#
# A type swap itself does not fire row triggers — a table rewrite bypasses
# them — so the trigger blocks the backfill, not the migration.
#
# DATABASE_URL must be Supabase's *session pooler* URI (port 5432, host
# ...pooler.supabase.com). The direct db.<ref>.supabase.co host is IPv6-only.
# ===========================================================================
set -euo pipefail

if [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR: DATABASE_URL is not set." >&2
  echo "  DATABASE_URL='postgresql://...' db/scripts/advanced_status_audit.sh" >&2
  exit 2
fi

command -v psql >/dev/null 2>&1 || { echo "ERROR: psql not found on PATH." >&2; exit 2; }

# Read-only for the whole session, set on the connection rather than with an
# inline `begin; set transaction read only;` — those emit BEGIN/SET/COMMIT
# command tags that land in -At output and corrupt the parsed counts below.
# The server refuses any write regardless of what this script is edited to say.
export PGOPTIONS="-c default_transaction_read_only=on"

# -X ignores ~/.psqlrc so a local setting cannot change what this reports.
psql_ro() { psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 "$@"; }

echo "==> Status distribution across every column typed application_status"
psql_ro <<'SQL'
select
  'applications.status'          as column,
  status::text                   as value,
  count(*)                       as rows
from applications
group by 1, 2

union all
select
  'application_events.from_status',
  from_status::text,
  count(*)
from application_events
where from_status is not null
group by 1, 2

union all
select
  'application_events.to_status',
  to_status::text,
  count(*)
from application_events
where to_status is not null
group by 1, 2

order by 1, 2;
SQL

echo
echo "==> Rewrite cost (the type swap takes ACCESS EXCLUSIVE on each of these)"
psql_ro <<'SQL'
select
  c.relname                                    as table,
  case when c.reltuples < 0 then 'never analyzed'
       else to_char(c.reltuples::bigint, 'FM999,999,999') end as est_rows,
  pg_size_pretty(pg_total_relation_size(c.oid)) as total_size
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('applications', 'application_events')
order by 1;
SQL

echo
echo "==> Verdict"

# Tab-separated so the shell can branch on it: apps<TAB>events.
read -r APPS EVENTS <<<"$(psql_ro -At -F $'\t' <<'SQL'
select
  (select count(*) from applications where status = 'advanced'),
  (select count(*) from application_events
     where from_status = 'advanced' or to_status = 'advanced');
SQL
)"

case "${APPS}${EVENTS}" in
  *[!0-9]* | '' )
    echo "ERROR: could not read the counts back from psql." >&2
    echo "  applications='${APPS}' application_events='${EVENTS}'" >&2
    echo "  Refusing to report a verdict — treat this as UNKNOWN, not clean." >&2
    exit 3
    ;;
esac

echo "    applications.status = 'advanced' : ${APPS}"
echo "    application_events  = 'advanced' : ${EVENTS}"
echo

if [ "$EVENTS" -gt 0 ]; then
  cat <<'MSG'
    BLOCKED — the audit log records 'advanced'.

    application_events is append-only (trg_prevent_audit_mutation raises on
    UPDATE). Clearing these rows means disabling that trigger and rewriting
    history to erase a transition that genuinely occurred.

    Recommendation: keep 'advanced' in the enum permanently and document it as
    historical-only. Phase 1 (removing the dead readers) still needs care:
    decisionExport.ts sorts an 'advanced' candidate into `advancing`, and with
    real rows present that branch is live, not dead.
MSG
  exit 1
fi

if [ "$APPS" -gt 0 ]; then
  cat <<'MSG'
    BACKFILL FIRST — live rows hold 'advanced', but the audit log is clean.

    applications has no append-only trigger, so these can be corrected. Decide
    what they should have been: 'in_progress' matches what advancing writes
    today. Do it as its own migration, verify with this script again, then run
    the enum swap.
MSG
  exit 1
fi

cat <<'MSG'
    CLEAR — no row anywhere holds 'advanced'.

    Phase 1 (remove the five dead readers and the test fixtures) and Phase 2
    (the enum swap) are both safe. Re-run this immediately before applying the
    migration: it is a point-in-time check, and the value stays reachable by
    anything that writes the column outside the Worker.
MSG

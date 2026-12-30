#!/usr/bin/env bash
# Move the QA cycle. Usage: qa/state.sh <window|stage> [phase]
#   windows: upcoming | open | closed          (no phase)
#   stages : application | coffee_chat | group_showcase | decision
#            (group_showcase is the merged "Showcase & Final Round")
#            with a phase: setup | grading | deliberation | closed   (default setup)
#   cohort coffee_chat | cohort group_showcase : also move everyone still in the running into that round
#   session start | session end     : the next session of this round began 10 minutes ago | is over
#   interview start | interview end : the same for the next interview time
set -euo pipefail
. "$(dirname "$0")/config.sh"
q() { qa_psql -At -c "$1"; }
usage() { sed -n '2,/^set -e/p' qa/state.sh | sed '$d'; exit 1; }
case "${1:-}" in
  cohort)
    case "${2:-}" in coffee_chat|group_showcase) ;; *) usage;; esac
    q "update applications a set stage='$2' from cycles c where c.id=a.cycle_id and c.is_active and a.status='in_progress'"
    echo "in the round now: $(q "select count(*) from applications where stage='$2' and status='in_progress'")"
    exec qa/state.sh "$2" setup;;
  session|interview)
    case "${2:-}" in start) AT="now()-interval '10 minutes'";; end) AT="now()-make_interval(mins=>s.minutes+5)";; *) usage;; esac
    if [ "$1" = session ]; then T=round_sessions; W="and s.stage=c.current_stage"; else T=interview_slots; W=""; fi
    # The earliest one not yet over, so "start" then "end" act on the same one.
    ID=$(q "select s.id from $T s join cycles c on c.id=s.cycle_id where c.is_active $W and s.starts_at+make_interval(mins=>s.minutes)>now() order by s.starts_at limit 1")
    [ -n "$ID" ] || { echo "nothing left to $2"; exit 1; }
    q "update $T s set starts_at=$AT where s.id='$ID'"
    if [ "$1" = session ]; then q "update pnm_groups g set scheduled_at=s.starts_at from round_sessions s where s.id='$ID' and g.session_id=s.id"; fi
    q "select '$1 at '||coalesce(nullif(location,''),'(no place)')||' now starts '||to_char(starts_at at time zone 'America/Los_Angeles','Mon DD HH12:MI AM')||' Pacific' from $T where id='$ID'"
    exit 0;;
esac
P="${2:-setup}"
case "$P" in setup|grading|deliberation|closed) ;; *) echo "bad phase"; usage;; esac
case "${1:-}" in
  upcoming) q "update cycles set applications_open_at=now()+interval '3 days', applications_close_at=now()+interval '17 days' where is_active";;
  open)     q "update cycles set applications_open_at=now()-interval '7 days', applications_close_at=now()+interval '14 days' where is_active";;
  closed)   q "update cycles set applications_open_at=now()-interval '21 days', applications_close_at=now()-interval '1 hour' where is_active";;
  application|coffee_chat|group_showcase|decision) q "update cycles set current_stage='$1' where is_active"
    # Separate update: a trigger resets the phase whenever the stage changes.
    q "update cycles set current_phase='$P' where is_active";;
  *) usage;;
esac
q "select name||' | stage '||current_stage||' | phase '||current_phase||' | opens '||applications_open_at::date||' | closes '||applications_close_at from cycles where is_active"

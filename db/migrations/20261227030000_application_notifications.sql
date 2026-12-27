-- ===========================================================================
-- Record decision emails per round.
--
-- applications.decision_notified_at is one stamp for the whole cycle, so anyone
-- emailed about one round was left out of every later round's emails. It is
-- still written, but nothing decides who to email by it any more.
-- ===========================================================================

begin;

-- Which rounds' decisions each candidate has been emailed about, so an email for
-- one round doesn't count as the next one's. The Final Round's decision moves
-- people on to 'decision', so all three last stages share the group_showcase row.
-- Written only by the Worker (server/src/data/deliberation.ts recordNotified).
create table application_notifications (
  application_id uuid not null references applications(id) on delete cascade,
  stage          stage not null check (stage in ('application', 'coffee_chat', 'group_showcase')),
  sent_at        timestamptz not null default now(),
  sent_by        uuid references users(id) on delete set null,
  primary key (application_id, stage)
);

create index application_notifications_sent_by_idx on application_notifications (sent_by);

revoke all on table application_notifications from public, anon, authenticated;
alter table application_notifications enable row level security;

comment on table application_notifications is
  'One row per candidate and round whose decision email has gone out; sent_at is the latest. Written only by the Worker.';

-- Backfill from the note each email left in application_events. There are two:
--   "Decision email sent (advancing) for round X via Resend"  X is the round
--   "Decision email sent for stage X via Resend"              X is where they
--       were afterwards: the same round if they had been accepted or rejected,
--       the one before if they had been advanced.
with emails as (
  select e.application_id, e.actor_id, e.occurred_at,
         e.note like 'Decision email sent (%' as names_round,
         substring(e.note from ' ([a-z_]+) via Resend$') as named,
         (select t.to_status
          from application_events t
          where t.application_id = e.application_id
            and t.to_status is not null
            and t.occurred_at <= e.occurred_at
          order by t.occurred_at desc
          limit 1) as status_then
  from application_events e
  where e.note ~ '^Decision email sent (\((advancing|rejected)\) for round|for stage) [a-z_]+ via Resend$'
),
rounds as (
  select application_id, actor_id, occurred_at,
         case
           when names_round or status_then in ('accepted', 'rejected') then
             case when named in ('final_round', 'decision') then 'group_showcase' else named end
           when named = 'coffee_chat' then 'application'
           when named in ('group_showcase', 'final_round') then 'coffee_chat'
         end as round
  from emails
)
insert into application_notifications (application_id, stage, sent_at, sent_by)
select distinct on (application_id, round) application_id, round::stage, occurred_at, actor_id
from rounds
where round is not null
order by application_id, round, occurred_at desc;

-- Stamped, but the note was never written (it was best effort): take the round
-- their latest decision was made in, rather than risk emailing them twice.
insert into application_notifications (application_id, stage, sent_at)
select a.id,
       case
         when a.status in ('accepted', 'rejected') then
           case when a.stage in ('final_round', 'decision') then 'group_showcase' else a.stage end
         when a.stage in ('application', 'coffee_chat') then 'application'
         when a.stage in ('group_showcase', 'final_round') then 'coffee_chat'
         else 'group_showcase'
       end::stage,
       a.decision_notified_at
from applications a
where a.decision_notified_at is not null
  and not exists (select 1 from application_notifications n where n.application_id = a.id);

commit;

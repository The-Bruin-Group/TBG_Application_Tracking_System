-- ===========================================================================
-- Record which decision each round's email announced.
--
-- A row only said that a round had been emailed, so a candidate whose decision
-- was corrected afterwards was skipped as already notified and never told.
-- ===========================================================================

begin;

-- What the latest email said. Null when that isn't known, which still counts as
-- notified: a missed correction is better than telling someone twice.
alter table application_notifications
  add column decision text check (decision in ('advancing', 'rejected'));

-- Backfill from the note each email left in application_events, read the way
-- 20261227030000 read them. A note older than the row's own email is about an
-- earlier one, so it is ignored; the minute allows for the two clocks involved.
with emails as (
  select e.application_id, e.occurred_at,
         substring(e.note from '^Decision email sent \((advancing|rejected)\)') as said,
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
  select application_id, occurred_at,
         coalesce(said, case when status_then = 'rejected' then 'rejected' else 'advancing' end) as decision,
         case
           when said is not null or status_then in ('accepted', 'rejected') then
             case when named in ('final_round', 'decision') then 'group_showcase' else named end
           when named = 'coffee_chat' then 'application'
           when named in ('group_showcase', 'final_round') then 'coffee_chat'
         end as round
  from emails
),
latest as (
  select distinct on (application_id, round) application_id, round, decision, occurred_at
  from rounds
  where round is not null
  order by application_id, round, occurred_at desc
)
update application_notifications n
set decision = l.decision
from latest l
where l.application_id = n.application_id
  and l.round = n.stage::text
  and l.occurred_at >= n.sent_at - interval '1 minute';

commit;

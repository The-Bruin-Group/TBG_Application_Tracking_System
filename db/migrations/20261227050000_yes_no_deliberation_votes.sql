-- ===========================================================================
-- Yes/No deliberation votes (#198).
--
-- The new vote gets its own column. Votes cast on the old 1-5 scale stay in
-- `score`, untouched, and are never read as a Yes or a No.
--
-- deliberation_scores_adjusted() stays for now: this runs before the new Worker
-- is live, and the old one still calls it. Drop it in a later migration.
-- ===========================================================================

begin;

alter table deliberation_votes
  add column vote text constraint deliberation_votes_vote_check check (vote in ('yes', 'no')),
  alter column score drop not null;

comment on column deliberation_votes.vote is
  'yes or no; null when the voter removed their vote, or only voted on the old 1-5 scale (#198).';
comment on column deliberation_votes.score is
  'History: votes on the 1-5 scale used before #198. No longer written or counted.';

create function deliberation_vote_tally(p_cycle uuid, p_stage stage)
returns table (application_id uuid, yes_votes integer, no_votes integer)
language sql stable security definer set search_path = public as $$
  select dv.application_id,
         (count(*) filter (where dv.vote = 'yes'))::integer,
         (count(*) filter (where dv.vote = 'no'))::integer
    from deliberation_votes dv
   where dv.cycle_id = p_cycle and dv.stage = p_stage and dv.vote is not null
   group by dv.application_id;
$$;

revoke all on function deliberation_vote_tally(uuid, stage) from public, anon, authenticated;
grant execute on function deliberation_vote_tally(uuid, stage) to service_role;

commit;

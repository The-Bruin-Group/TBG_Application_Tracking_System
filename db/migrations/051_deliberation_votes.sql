-- ---------------------------------------------------------------------------
-- 051 · Deliberation Votes & Scoring Separation
--
-- Separates member deliberation votes from interview round rubric reviews.
-- Previously, deliberation votes were saved into the reviews table, which
-- overwrote interview rubric reviews if the same reviewer participated in both.
--
-- This migration introduces:
-- 1. deliberation_votes: Dedicated table for 1–5 deliberation votes per candidate,
--    voter, cycle, and stage.
-- 2. Phase protection trigger ensuring non-admin members can only cast or update
--    votes during the 'deliberation' phase.
-- 3. deliberation_scores_adjusted: Fast RPC running the two-way additive
--    ridge-regularized alternating means model on deliberation_votes.
-- ---------------------------------------------------------------------------

begin;

create table if not exists deliberation_votes (
  id             uuid primary key default gen_random_uuid(),
  cycle_id       uuid not null references cycles(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  user_id        uuid not null references users(id) on delete restrict,
  stage          stage not null,
  score          integer not null check (score between 1 and 5),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (application_id, user_id, stage)
);

create index if not exists deliberation_votes_app_stage_idx on deliberation_votes (application_id, stage);
create index if not exists deliberation_votes_cycle_stage_idx on deliberation_votes (cycle_id, stage);
create index if not exists deliberation_votes_user_idx on deliberation_votes (user_id);

alter table deliberation_votes enable row level security;

-- Protect vote secrecy: members read own votes; admins read all
drop policy if exists deliberation_votes_select on deliberation_votes;
create policy deliberation_votes_select on deliberation_votes
  for select using (user_id = auth.uid() or current_role_is('admin'));

-- Staff can insert their own votes
drop policy if exists deliberation_votes_insert on deliberation_votes;
create policy deliberation_votes_insert on deliberation_votes
  for insert with check (
    is_staff() and user_id = auth.uid()
  );

-- Allow staff to update their own votes, or admins to manage
drop policy if exists deliberation_votes_update on deliberation_votes;
create policy deliberation_votes_update on deliberation_votes
  for update using (
    (is_staff() and user_id = auth.uid()) or current_role_is('admin')
  ) with check (
    (is_staff() and user_id = auth.uid()) or current_role_is('admin')
  );

-- Allow staff to delete their own votes, or admins to manage
drop policy if exists deliberation_votes_delete on deliberation_votes;
create policy deliberation_votes_delete on deliberation_votes
  for delete using (
    (is_staff() and user_id = auth.uid()) or current_role_is('admin')
  );

-- Trigger: protect deliberation vote phase
create or replace function protect_deliberation_vote_phase() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_phase round_phase;
begin
  if current_role_is('admin') then return coalesce(new, old); end if;

  select c.current_phase into v_phase
  from cycles c
  join applications a on a.cycle_id = c.id
  where a.id = coalesce(new.application_id, old.application_id);

  if v_phase is distinct from 'deliberation' then
    raise exception 'deliberation votes can only be cast or modified during the deliberation phase' using errcode = 'P0001';
  end if;

  return coalesce(new, old);
end;
$$;

drop trigger if exists protect_deliberation_vote_phase_trg on deliberation_votes;
create trigger protect_deliberation_vote_phase_trg
  before insert or update or delete on deliberation_votes
  for each row execute function protect_deliberation_vote_phase();

-- Bias-adjusted scoring engine for deliberation votes (two-way additive model)
create or replace function deliberation_scores_adjusted(p_cycle uuid, p_stage stage)
returns table (
  application_id uuid,
  raw_mean       numeric,
  adjusted_mean  numeric,
  adjustment     numeric,
  n_reviews      integer,
  low_score      numeric,
  high_score     numeric
)
language plpgsql stable security definer set search_path = public as $$
declare
  v_app_ids   uuid[];
  v_voter_ids uuid[];
  v_oa        integer[];          -- observation -> candidate index
  v_ovr       integer[];          -- observation -> voter index
  v_ov        double precision[]; -- observation -> score
  n           integer;            -- candidates
  nr          integer;            -- voters
  m           integer;            -- observations
  mu          double precision;
  c           double precision[]; -- candidate effects
  r           double precision[]; -- voter effects
  c_sum       double precision[];
  c_cnt       integer[];
  r_sum       double precision[];
  r_cnt       integer[];
  it          integer;
  k           integer;
  i           integer;
  rmean       double precision;
  lambda      constant double precision := 1.0; -- voter-effect shrinkage
  iters       constant integer          := 100;
begin
  if not is_staff() then
    raise exception 'only club staff may read scores' using errcode = '42501';
  end if;

  select array_agg(distinct dv.application_id order by dv.application_id)
    into v_app_ids
  from deliberation_votes dv
  where dv.cycle_id = p_cycle and dv.stage = p_stage;

  n := coalesce(array_length(v_app_ids, 1), 0);
  if n = 0 then
    return;
  end if;

  select array_agg(distinct dv.user_id order by dv.user_id)
    into v_voter_ids
  from deliberation_votes dv
  where dv.cycle_id = p_cycle and dv.stage = p_stage;
  nr := coalesce(array_length(v_voter_ids, 1), 0);

  with obs as (
    select
      array_position(v_app_ids, dv.application_id) as oa,
      array_position(v_voter_ids, dv.user_id)       as ovr,
      (dv.score)::double precision                  as s
    from deliberation_votes dv
    where dv.cycle_id = p_cycle and dv.stage = p_stage
  )
  select
    coalesce(array_agg(oa),  '{}'::integer[]),
    coalesce(array_agg(ovr), '{}'::integer[]),
    coalesce(array_agg(s),   '{}'::double precision[])
    into v_oa, v_ovr, v_ov
  from obs;

  m := coalesce(array_length(v_ov, 1), 0);
  if m = 0 then
    return;
  end if;

  select avg(val) into mu from unnest(v_ov) as val;

  c := array_fill(0.0::double precision, array[n]);
  r := array_fill(0.0::double precision, array[nr]);

  for it in 1..iters loop
    c_sum := array_fill(0.0::double precision, array[n]);
    c_cnt := array_fill(0, array[n]);
    for k in 1..m loop
      c_sum[v_oa[k]] := c_sum[v_oa[k]] + (v_ov[k] - mu - r[v_ovr[k]]);
      c_cnt[v_oa[k]] := c_cnt[v_oa[k]] + 1;
    end loop;
    for i in 1..n loop
      if c_cnt[i] > 0 then
        c[i] := c_sum[i] / c_cnt[i];
      end if;
    end loop;

    r_sum := array_fill(0.0::double precision, array[nr]);
    r_cnt := array_fill(0, array[nr]);
    for k in 1..m loop
      r_sum[v_ovr[k]] := r_sum[v_ovr[k]] + (v_ov[k] - mu - c[v_oa[k]]);
      r_cnt[v_ovr[k]] := r_cnt[v_ovr[k]] + 1;
    end loop;
    for i in 1..nr loop
      r[i] := r_sum[i] / (r_cnt[i] + lambda);
    end loop;

    select avg(val) into rmean from unnest(r) as val;
    for i in 1..nr loop
      r[i] := r[i] - coalesce(rmean, 0.0);
    end loop;
  end loop;

  return query
  with stats as (
    select
      dv.application_id,
      avg(dv.score::numeric)   as raw_avg,
      count(*)::integer        as vote_cnt,
      min(dv.score::numeric)   as min_s,
      max(dv.score::numeric)   as max_s
    from deliberation_votes dv
    where dv.cycle_id = p_cycle and dv.stage = p_stage
    group by dv.application_id
  )
  select
    v_app_ids[idx] as application_id,
    round(s.raw_avg, 2) as raw_mean,
    round(greatest(1.0, least(5.0, (mu + c[idx])))::numeric, 2) as adjusted_mean,
    round((greatest(1.0, least(5.0, (mu + c[idx])))::numeric - s.raw_avg), 2) as adjustment,
    s.vote_cnt as n_reviews,
    s.min_s    as low_score,
    s.max_s    as high_score
  from generate_subscripts(v_app_ids, 1) as idx
  join stats s on s.application_id = v_app_ids[idx];
end;
$$;

revoke all on function deliberation_scores_adjusted(uuid, stage) from public, anon;
grant execute on function deliberation_scores_adjusted(uuid, stage) to authenticated;

commit;

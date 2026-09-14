-- Pairwise prune and reviewer reassignment, moved from the Worker into SQL.
--
-- Both used to read every comparison in the cycle through the Worker in pages
-- of 1000, then delete or update in chunks of 100. On a large cycle that is
-- more than the Workers free plan's 50 subrequests per invocation, and paging
-- without an ORDER BY can skip or repeat rows between pages, so the coverage
-- the old prune computed was not even reliable. Each is now one call.
--
-- The algorithms are unchanged, including their greedy, order-dependent
-- choices; the order is now defined (assigned_at, id) instead of whatever order
-- the unordered pages happened to arrive in. Both walk the open rows with
-- FOR UPDATE, so a comparison submitted mid-run can't be pruned or moved.
--
-- Prune reads every open comparison once, with each candidate's starting
-- coverage, and runs the greedy pass over an in-memory array, then deletes in
-- one statement: ~0.1 s for 60,000 comparisons. (Counting coverage per row with
-- a query took two minutes at that size.) Reassign uses the table as its
-- running load counter — a moved row now counts for its new reviewer — which
-- is cheap because it only walks one reviewer's open comparisons.
--
-- SECURITY INVOKER and executable only by the service role: the Worker checks
-- the actor is an admin first. Called directly by anyone else, they run with
-- that caller's own rights.
--
-- db/schema.sql carries the same definitions.

begin;

-- Remove open comparisons beyond the target coverage. A comparison goes only
-- when BOTH of its candidates would still have more than p_target comparisons,
-- so no candidate drops below the target, and never once submitted. Returns
-- the number removed.
create or replace function prune_pairwise_comparisons(p_cycle uuid, p_target integer)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_cov    integer[] := '{}';  -- running coverage, by candidate index
  v_ids    uuid[]    := '{}';
  r        record;
  v_pruned integer;
begin
  if p_target is null or p_target < 1 then
    raise exception 'target coverage must be at least 1' using errcode = '22023';
  end if;

  -- Lock the open comparisons first, so none is submitted mid-run.
  perform 1 from pairwise_comparisons
   where cycle_id = p_cycle and submitted_at is null
     for update;

  -- One statement, one snapshot: every open comparison in order, with each of
  -- its candidates' index and starting coverage (every comparison, submitted or
  -- not, that the candidate is in). The greedy pass then runs in memory — two
  -- array reads and at most two writes per row, no query per row.
  for r in
    with occurrences as (
      select application_a_id as app from pairwise_comparisons where cycle_id = p_cycle
      union all
      select application_b_id from pairwise_comparisons where cycle_id = p_cycle
    ),
    coverage as (
      select app, count(*)::integer as n, (row_number() over (order by app))::integer as idx
        from occurrences
       group by app
    )
    select c.id, ca.idx as a_idx, ca.n as a_n, cb.idx as b_idx, cb.n as b_n
      from pairwise_comparisons c
      join coverage ca on ca.app = c.application_a_id
      join coverage cb on cb.app = c.application_b_id
     where c.cycle_id = p_cycle and c.submitted_at is null
     order by c.assigned_at, c.id
  loop
    if v_cov[r.a_idx] is null then v_cov[r.a_idx] := r.a_n; end if;
    if v_cov[r.b_idx] is null then v_cov[r.b_idx] := r.b_n; end if;

    if v_cov[r.a_idx] > p_target and v_cov[r.b_idx] > p_target then
      v_ids := v_ids || r.id;
      v_cov[r.a_idx] := v_cov[r.a_idx] - 1;
      v_cov[r.b_idx] := v_cov[r.b_idx] - 1;
    end if;
  end loop;

  delete from pairwise_comparisons where id = any(v_ids) and submitted_at is null;
  get diagnostics v_pruned = row_count;
  return v_pruned;
end;
$$;

revoke all on function prune_pairwise_comparisons(uuid, integer) from public, anon, authenticated;
grant execute on function prune_pairwise_comparisons(uuid, integer) to service_role;

-- Hand each open comparison of p_from to the target holding the fewest
-- comparisons in the cycle who doesn't already hold that pair; ties go to the
-- earlier target in p_targets. Submitted comparisons stay put. Returns
-- {moved, total_open}.
create or replace function reassign_pairwise_reviewer(p_cycle uuid, p_from uuid, p_targets uuid[])
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  r       record;
  v_to    uuid;
  v_moved integer := 0;
  v_open  integer := 0;
begin
  for r in
    select id, application_a_id, application_b_id
      from pairwise_comparisons
     where cycle_id = p_cycle and reviewer_id = p_from and submitted_at is null
     order by assigned_at, id
       for update
  loop
    v_open := v_open + 1;

    select t.reviewer into v_to
      from unnest(p_targets) with ordinality as t(reviewer, ord)
     where not exists (
             select 1 from pairwise_comparisons held
              where held.cycle_id = p_cycle
                and held.reviewer_id = t.reviewer
                and held.application_a_id = r.application_a_id
                and held.application_b_id = r.application_b_id
           )
     order by (select count(*) from pairwise_comparisons load
                where load.cycle_id = p_cycle and load.reviewer_id = t.reviewer),
              t.ord
     limit 1;

    if v_to is not null then
      update pairwise_comparisons set reviewer_id = v_to
       where id = r.id and submitted_at is null;
      if found then
        v_moved := v_moved + 1;
      end if;
    end if;
  end loop;

  return jsonb_build_object('moved', v_moved, 'total_open', v_open);
end;
$$;

revoke all on function reassign_pairwise_reviewer(uuid, uuid, uuid[]) from public, anon, authenticated;
grant execute on function reassign_pairwise_reviewer(uuid, uuid, uuid[]) to service_role;

commit;

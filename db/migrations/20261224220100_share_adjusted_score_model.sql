-- ===========================================================================
-- One copy of the reviewer-bias model (#190).
--
-- application_scores_adjusted() and deliberation_scores_adjusted() each carried
-- the whole two-way additive fit. It moves to fit_candidate_scores(); the two
-- functions keep their signatures, grants and results, and differ only in where
-- the scores come from and how they round.
--
-- fit_candidate_scores() is internal: both callers are SECURITY DEFINER, so no
-- role needs EXECUTE on it.
-- ===========================================================================

begin;

-- The model above, for whoever gathers the observations: one entry per score in
-- each of p_candidate, p_scorer (indexes from 1) and p_score. Returns
-- μ + candidate_i for each candidate, not yet clamped.
create or replace function fit_candidate_scores(
  p_candidate    integer[],
  p_scorer       integer[],
  p_score        double precision[],
  p_n_candidates integer,
  p_n_scorers    integer
)
returns double precision[]
language plpgsql immutable security invoker set search_path = public as $$
declare
  mu     double precision;
  c      double precision[] := array_fill(0::double precision, array[p_n_candidates]);
  r      double precision[] := array_fill(0::double precision, array[p_n_scorers]);
  c_sum  double precision[];
  c_cnt  integer[];
  r_sum  double precision[];
  r_cnt  integer[];
  m      integer := cardinality(p_score);
  it     integer;
  k      integer;
  i      integer;
  rmean  double precision;
  lambda constant double precision := 1.0; -- scorer-effect shrinkage
  iters  constant integer          := 100;
begin
  select avg(x) into mu from unnest(p_score) x;

  for it in 1..iters loop
    -- Candidate effects: mean residual after removing μ and the scorer effect.
    c_sum := array_fill(0::double precision, array[p_n_candidates]);
    c_cnt := array_fill(0, array[p_n_candidates]);
    for k in 1..m loop
      c_sum[p_candidate[k]] := c_sum[p_candidate[k]] + (p_score[k] - mu - r[p_scorer[k]]);
      c_cnt[p_candidate[k]] := c_cnt[p_candidate[k]] + 1;
    end loop;
    for i in 1..p_n_candidates loop
      if c_cnt[i] > 0 then
        c[i] := c_sum[i] / c_cnt[i];
      end if;
    end loop;

    -- Scorer effects: ridge-regularized mean residual after μ and candidate.
    r_sum := array_fill(0::double precision, array[p_n_scorers]);
    r_cnt := array_fill(0, array[p_n_scorers]);
    for k in 1..m loop
      r_sum[p_scorer[k]] := r_sum[p_scorer[k]] + (p_score[k] - mu - c[p_candidate[k]]);
      r_cnt[p_scorer[k]] := r_cnt[p_scorer[k]] + 1;
    end loop;
    for i in 1..p_n_scorers loop
      r[i] := r_sum[i] / (r_cnt[i] + lambda);
    end loop;

    -- Anchor: scorer effects sum to zero, keeping μ + candidate on-scale.
    select avg(x) into rmean from unnest(r) x;
    for i in 1..p_n_scorers loop
      r[i] := r[i] - rmean;
    end loop;
  end loop;

  for i in 1..p_n_candidates loop
    c[i] := mu + c[i];
  end loop;
  return c;
end;
$$;

revoke all on function fit_candidate_scores(integer[], integer[], double precision[], integer, integer)
  from public, anon, authenticated, service_role;

create or replace function application_scores_adjusted(p_cycle uuid, p_stage stage)
returns table (
  application_id uuid,
  raw_mean       numeric,
  adjusted_mean  numeric,
  adjustment     numeric,
  n_reviews      integer
)
language plpgsql stable security definer set search_path = public as $$
declare
  v_app_ids uuid[];
  v_rev_ids uuid[];
  v_oa      integer[];          -- observation -> candidate index
  v_or      integer[];          -- observation -> reviewer index
  v_ov      double precision[]; -- observation -> score
  n         integer;            -- candidates
  nr        integer;            -- reviewers
  v_fit     double precision[]; -- fitted score per candidate
begin

  select array_agg(distinct rs.application_id order by rs.application_id)
    into v_app_ids
  from review_scores rs
  where rs.cycle_id = p_cycle and rs.stage = p_stage
    and rs.submitted_at is not null and rs.is_complete
    and rs.overall_score is not null;

  n := coalesce(array_length(v_app_ids, 1), 0);
  if n = 0 then
    return;
  end if;

  select array_agg(distinct rs.reviewer_id order by rs.reviewer_id)
    into v_rev_ids
  from review_scores rs
  where rs.cycle_id = p_cycle and rs.stage = p_stage
    and rs.submitted_at is not null and rs.is_complete
    and rs.overall_score is not null;
  nr := coalesce(array_length(v_rev_ids, 1), 0);

  -- Resolve every observation to (candidate index, reviewer index, value) once.
  select
    array_agg(array_position(v_app_ids, rs.application_id)),
    array_agg(array_position(v_rev_ids, rs.reviewer_id)),
    array_agg(rs.overall_score::double precision)
    into v_oa, v_or, v_ov
  from review_scores rs
  where rs.cycle_id = p_cycle and rs.stage = p_stage
    and rs.submitted_at is not null and rs.is_complete
    and rs.overall_score is not null;

  v_fit := fit_candidate_scores(v_oa, v_or, v_ov, n, nr);

  -- Subquery columns are aliased to non-OUT names (mean_val/cnt) so plpgsql
  -- never confuses them with the RETURNS TABLE output columns. The adjusted
  -- mean is clamped to the 1-5 scale every score is given on.
  return query
  select
    v_app_ids[gs.idx],
    agg.mean_val,
    round(greatest(1.0, least(5.0, v_fit[gs.idx]))::numeric, 4),
    round((greatest(1.0, least(5.0, v_fit[gs.idx])) - agg.mean_val)::numeric, 4),
    agg.cnt
  from generate_series(1, n) as gs(idx)
  cross join lateral (
    select
      avg(rs.overall_score)::numeric as mean_val,
      count(*)::integer              as cnt
    from review_scores rs
    where rs.cycle_id = p_cycle and rs.stage = p_stage
      and rs.submitted_at is not null and rs.is_complete
      and rs.overall_score is not null
      and rs.application_id = v_app_ids[gs.idx]
  ) agg;
end;
$$;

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
  v_fit       double precision[]; -- fitted score per candidate
begin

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

  v_fit := fit_candidate_scores(v_oa, v_ovr, v_ov, n, nr);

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
    round(greatest(1.0, least(5.0, v_fit[idx]))::numeric, 2) as adjusted_mean,
    round((greatest(1.0, least(5.0, v_fit[idx]))::numeric - s.raw_avg), 2) as adjustment,
    s.vote_cnt as n_reviews,
    s.min_s    as low_score,
    s.max_s    as high_score
  from generate_subscripts(v_app_ids, 1) as idx
  join stats s on s.application_id = v_app_ids[idx];
end;
$$;

commit;

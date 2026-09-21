-- Keep rubric adjusted means on the 1-5 scale.
--
-- application_scores_adjusted() returned mu + candidate_effect as is, so a
-- candidate at the edge of the scale could come back as 5.08 or 0.9: a perfect
-- score from a reviewer who is harsh on everyone else is read as even better
-- than perfect. It is now clamped to [1, 5], as deliberation_scores_adjusted()
-- already was, and `adjustment` is taken from the clamped value.
--
-- Signature unchanged, so `create or replace` keeps the existing grants.

begin;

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
  m         integer;            -- observations
  mu        double precision;
  c         double precision[]; -- candidate effects
  r         double precision[]; -- reviewer effects
  c_sum     double precision[];
  c_cnt     integer[];
  r_sum     double precision[];
  r_cnt     integer[];
  it        integer;
  k         integer;
  i         integer;
  rmean     double precision;
  lambda    constant double precision := 1.0; -- reviewer-effect shrinkage
  iters     constant integer          := 100;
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
  m := coalesce(array_length(v_ov, 1), 0);

  select avg(x) into mu from unnest(v_ov) x;

  c := array_fill(0::double precision, array[n]);
  r := array_fill(0::double precision, array[nr]);

  for it in 1..iters loop
    -- Candidate effects: mean residual after removing μ and the reviewer effect.
    c_sum := array_fill(0::double precision, array[n]);
    c_cnt := array_fill(0, array[n]);
    for k in 1..m loop
      c_sum[v_oa[k]] := c_sum[v_oa[k]] + (v_ov[k] - mu - r[v_or[k]]);
      c_cnt[v_oa[k]] := c_cnt[v_oa[k]] + 1;
    end loop;
    for i in 1..n loop
      if c_cnt[i] > 0 then
        c[i] := c_sum[i] / c_cnt[i];
      end if;
    end loop;

    -- Reviewer effects: ridge-regularized mean residual after μ and candidate.
    r_sum := array_fill(0::double precision, array[nr]);
    r_cnt := array_fill(0, array[nr]);
    for k in 1..m loop
      r_sum[v_or[k]] := r_sum[v_or[k]] + (v_ov[k] - mu - c[v_oa[k]]);
      r_cnt[v_or[k]] := r_cnt[v_or[k]] + 1;
    end loop;
    for i in 1..nr loop
      r[i] := r_sum[i] / (r_cnt[i] + lambda);
    end loop;

    -- Anchor: reviewer effects sum to zero, keeping μ + candidate on-scale.
    select avg(x) into rmean from unnest(r) x;
    for i in 1..nr loop
      r[i] := r[i] - rmean;
    end loop;
  end loop;

  -- Subquery columns are aliased to non-OUT names (mean_val/cnt) so plpgsql
  -- never confuses them with the RETURNS TABLE output columns. The adjusted
  -- mean is clamped to the 1-5 scale every score is given on.
  return query
  select
    v_app_ids[gs.idx],
    agg.mean_val,
    round(greatest(1.0, least(5.0, mu + c[gs.idx]))::numeric, 4),
    round((greatest(1.0, least(5.0, mu + c[gs.idx])) - agg.mean_val)::numeric, 4),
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

commit;

-- ---------------------------------------------------------------------------
-- 028 · Applicant-screen round scoring
--
-- Powers the revamped Applicants screen: per-round word clouds and two scores
-- per candidate — the plain round average and a reviewer-bias-adjusted score.
--
-- Everything here is a SECURITY DEFINER function guarded by is_staff(): the
-- reviews table's RLS lets a member read only their own reviews, but the
-- applicants screen needs the aggregate keyword cloud and the consensus score
-- (never other reviewers' raw notes verbatim), so these functions read across
-- reviewers on the caller's behalf after checking that the caller is club
-- staff. Mirrors the pattern established by application_rankings() / the
-- deliberation RPCs.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Reviewer-bias-adjusted round scores (two-way additive model)
-- ---------------------------------------------------------------------------
--
-- The plain mean of a candidate's reviews conflates candidate quality with the
-- leniency/harshness of whoever happened to review them. We fit an additive
-- model over one round's complete reviews:
--
--     score_ij ≈ μ + candidate_i + reviewer_j
--
-- and report μ + candidate_i as the adjusted score — the candidate's standing
-- with each reviewer's bias removed. Solved by alternating means (cheap and
-- stable): with candidate effects held fixed, each reviewer effect is the mean
-- residual, and vice versa; a handful of passes converges.
--
-- Two robustness choices:
--   * Reviewer effects are RIDGE-regularized (divide by n_j + lambda), so a
--     reviewer with one or two reviews is shrunk toward "no bias" rather than
--     trusted to define their own scale from nothing.
--   * Reviewer effects are re-centered to mean zero every pass, which anchors
--     the model (μ + candidate_i lands on the original 1–5 score scale, so a
--     candidate seen by average-bias reviewers gets adjusted ≈ raw).
--
-- Caveat: the split between candidate and reviewer effects is only globally
-- comparable when the reviewer×candidate assignment graph is connected. With
-- disjoint assignment islands the per-island split is arbitrary up to a
-- constant; the global μ and zero-centering keep results sane but not provably
-- comparable across islands. For a single round of a club cohort this is
-- almost always fine.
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
  if not is_staff() then
    raise exception 'only club staff may read scores' using errcode = '42501';
  end if;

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
  -- never confuses them with the RETURNS TABLE output columns.
  return query
  select
    v_app_ids[gs.idx],
    agg.mean_val,
    round((mu + c[gs.idx])::numeric, 4),
    round((mu + c[gs.idx] - agg.mean_val)::numeric, 4),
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

revoke all on function application_scores_adjusted(uuid, stage) from public, anon;
grant execute on function application_scores_adjusted(uuid, stage) to authenticated;

-- ---------------------------------------------------------------------------
-- Round note corpus (for TF-IDF word clouds)
-- ---------------------------------------------------------------------------
--
-- All submitted note text for a round, one row per candidate. The applicants
-- drawer uses the target candidate's row as the document and every other row as
-- the corpus, so distinctive terms outrank pool-wide filler.
create or replace function round_review_notes(p_cycle uuid, p_stage stage)
returns table (
  application_id uuid,
  notes          text
)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_staff() then
    raise exception 'only club staff may read notes' using errcode = '42501';
  end if;

  return query
  select r.application_id, string_agg(nf.value, ' ')
  from reviews r
  join applications a on a.id = r.application_id
  cross join lateral jsonb_each_text(coalesce(r.note_fields, '{}'::jsonb)) as nf(key, value)
  where a.cycle_id = p_cycle and r.stage = p_stage
    and r.submitted_at is not null
  group by r.application_id;
end;
$$;

revoke all on function round_review_notes(uuid, stage) from public, anon;
grant execute on function round_review_notes(uuid, stage) to authenticated;

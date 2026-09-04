-- Migration 056: Restore the drifted RPCs, and narrow update_cycle_field_config.
--
-- Four functions the client calls were defined only in migrations and were
-- missing from schema.sql:
--
--   application_scores_adjusted        (028)  api/scoring.ts
--   round_review_notes                 (028)  api/scoring.ts
--   get_candidate_deliberation_detail  (019)  api/deliberation.ts
--   update_cycle_field_config          (043)  api/questions.ts
--
-- They exist on any database that has run every migration in order, including
-- production. They do NOT exist on a database rebuilt from schema.sql, which is
-- how a fresh environment is stood up — so those environments got a database the
-- client broke against on the scoring, deliberation and application-designer
-- screens.
--
-- Adding them to schema.sql fixes the rebuild path, but not the delta path:
-- base schema.sql + new migrations must also land on the same end state, and CI
-- verifies exactly that. So this migration recreates all four. CREATE OR REPLACE
-- with the definitions already in place makes it a no-op wherever they exist
-- (production), and the repair wherever they do not.
--
-- Privileges are restated for all four so a fresh build does not leave PUBLIC
-- with default EXECUTE. That is a real change for one of them: 043 shipped
-- update_cycle_field_config with no privilege statements at all, so PUBLIC kept
-- its default and the function is reachable with the anon key. The admin gate
-- inside it holds — an anon call raises 42501 and writes nothing — but it was
-- the only admin RPC in this schema without the revoke/grant pattern.
--
-- No behaviour change for any legitimate caller.


-- ---------------------------------------------------------------------------
-- Reviewer-bias-adjusted round scores (originally migration 028)
-- ---------------------------------------------------------------------------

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
-- Round note corpus for the TF-IDF word clouds (originally migration 028)
-- ---------------------------------------------------------------------------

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


-- ---------------------------------------------------------------------------
-- Per-candidate deliberation detail, loaded on selection (originally 019)
-- ---------------------------------------------------------------------------

create or replace function get_candidate_deliberation_detail(
  p_app uuid
)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_result jsonb;
begin
  -- Security Gate: Admin Only (same boundary as the roster RPC)
  if not current_role_is('admin') then
    raise exception 'only administrators can access candidate deliberation detail'
      using errcode = '42501';
  end if;

  select jsonb_build_object(
    'reviews', coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', r.id,
            'application_id', r.application_id,
            'reviewer_id', r.reviewer_id,
            'reviewer_name', u.full_name,
            'stage', r.stage,
            'scores', r.scores,
            'note_fields', r.note_fields,
            'submitted_at', r.submitted_at
          ) order by r.submitted_at desc nulls last
        )
        from reviews r
        join users u on u.id = r.reviewer_id
        where r.application_id = p_app
      ),
      '[]'::jsonb
    ),
    'responses', coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'prompt_id', q.id,
            'prompt', q.prompt,
            'answer', ar.answer
          ) order by q.position
        )
        from application_responses ar
        join questions q on q.id = ar.question_id
        where ar.application_id = p_app
      ),
      '[]'::jsonb
    ),
    'resumePath', (
      select max(case when d.kind = 'resume' then d.storage_path end)
      from documents d
      where d.application_id = p_app
    ),
    'nameBlockedResumePath', (
      select max(case when d.kind = 'name_blocked_resume' then d.storage_path end)
      from documents d
      where d.application_id = p_app
    )
  ) into v_result;

  return v_result;
end;
$$;
revoke all on function get_candidate_deliberation_detail(uuid) from public, anon;
grant execute on function get_candidate_deliberation_detail(uuid) to authenticated;


-- ---------------------------------------------------------------------------
-- Application-designer field config (originally migration 043)
-- ---------------------------------------------------------------------------

create or replace function update_cycle_field_config(p_cycle uuid, p_config jsonb)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') then
    raise exception 'only administrators may edit the cycle configuration' using errcode = '42501';
  end if;

  update cycles set field_config = p_config where id = p_cycle;
end;
$$;
revoke all on function update_cycle_field_config(uuid, jsonb) from public, anon;
grant execute on function update_cycle_field_config(uuid, jsonb) to authenticated;

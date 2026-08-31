-- ---------------------------------------------------------------------------
-- Migration 010: collapse Group Showcase + Final Round on the COHORT axis
-- ---------------------------------------------------------------------------
--
-- A candidate is never cut between Group Showcase and Final Round -- the two
-- events share one cohort. The cut is made on their *combined* performance, so
-- the set of people at Group Showcase is identical to the set at Final Round.
-- Storing those as two separate cohort positions duplicated that one value and
-- let the two cohorts drift apart (one candidate at `group_showcase`, another
-- at `final_round`), which the funnel must never show.
--
-- The fix separates the two axes that used to share the `stage` enum:
--
--   * COHORT axis (`applications.stage`): the combined interview gate IS the
--     `group_showcase` value. An application never sits at `final_round`.
--     Its cohort path is application -> coffee_chat -> group_showcase -> decision.
--
--   * REVIEW / EVENT axis (`cycles.current_stage`, `reviews.stage`,
--     `review_assignments.stage`, `round_categories`, `rubric_bands`,
--     `pnm_groups`, `interview_slots`): unchanged. Group Showcase (gi_*) and
--     Final Round (fi_*) remain two distinct grading events that both hang off
--     a candidate whose cohort stage is `group_showcase`.
--
-- The `stage` enum keeps all five values -- `final_round` survives as a cycle
-- phase and a review track; it is only removed from the *cohort* axis.

begin;

-- 1. Any application currently parked at `final_round` belongs to the combined
--    Group Showcase gate. Move it there. (No status change -- an active row
--    stays active, a decided row keeps its decision.)
update applications
   set stage = 'group_showcase'
 where stage = 'final_round';

-- 2. Forbid the cohort axis from ever visiting `final_round` again. Admin writes
--    go straight to the table, so this constraint -- not application code -- is
--    what actually holds the invariant.
alter table applications
  drop constraint if exists applications_cohort_stage_ck;
alter table applications
  add constraint applications_cohort_stage_ck
  check (stage <> 'final_round');

-- 3. Map a review/event stage onto the cohort stage it belongs to. Final Round
--    reviews attach to the `group_showcase` cohort; every other stage maps to
--    itself. Used wherever a review-side stage must be reconciled with the
--    cohort axis.
create or replace function cohort_stage(s stage) returns stage
language sql immutable as $$
  select case when s = 'final_round' then 'group_showcase'::stage else s end;
$$;

-- 4. Funnel counts: drop the redundant `final_round` row. `group_showcase` now
--    reports the combined gate (its `reached` already includes everyone who
--    went on to `decision`).
create or replace function funnel_counts(p_cycle uuid)
returns table (stage stage, reached integer, active integer, rejected integer)
language sql stable security definer set search_path = public as $$
  select
    s.stage,
    count(a.id) filter (where array_position(enum_range(null::stage), a.stage)
                            >= array_position(enum_range(null::stage), s.stage))::integer,
    count(a.id) filter (where a.stage = s.stage
                          and a.status not in ('rejected', 'withdrawn'))::integer,
    count(a.id) filter (where a.stage = s.stage and a.status = 'rejected')::integer
  from unnest(enum_range(null::stage)) as s(stage)
  left join applications a on a.cycle_id = p_cycle and a.status <> 'withdrawn'
  where is_staff() and s.stage <> 'final_round'
  group by s.stage
  order by array_position(enum_range(null::stage), s.stage);
$$;

revoke all on function funnel_counts(uuid) from public, anon;
grant execute on function funnel_counts(uuid) to authenticated;

-- 5. Reviewer progress used to filter assignments by `ra.stage = a.stage`, which
--    silently assumed the candidate's cohort stage and the round being graded
--    were the same value. They no longer are: during the Final Round event the
--    cohort sits at `group_showcase` while assignments carry `final_round`.
--    Filter by the round the club is actually running instead.
create or replace function reviewer_progress(p_cycle uuid)
returns table (
  reviewer_id      uuid,
  full_name        text,
  email            text,
  role             role,
  assigned         integer,
  complete         integer,
  in_progress      integer,
  not_started      integer,
  mean_score       numeric,
  last_activity_at timestamptz
)
language sql stable security definer set search_path = public as $$
  with assignments as (
    select ra.reviewer_id, ra.application_id, ra.stage
    from review_assignments ra
    join applications a on a.id = ra.application_id
    join cycles c on c.id = a.cycle_id
    where a.cycle_id = p_cycle and ra.stage = c.current_stage
  ),
  joined as (
    select
      asg.reviewer_id,
      asg.application_id,
      rs.submitted_at,
      rs.is_complete,
      rs.overall_score
    from assignments asg
    left join review_scores rs
      on rs.application_id = asg.application_id
     and rs.reviewer_id = asg.reviewer_id
     and rs.stage = asg.stage
  )
  select
    u.id,
    u.full_name,
    u.email::text,
    u.role,
    count(j.application_id)::integer,
    count(*) filter (where j.submitted_at is not null and j.is_complete)::integer,
    count(*) filter (where j.submitted_at is null and j.overall_score is not null
                        or (j.submitted_at is not null and not j.is_complete))::integer,
    count(*) filter (where j.submitted_at is null and j.overall_score is null)::integer,
    avg(j.overall_score) filter (where j.submitted_at is not null and j.is_complete),
    max(j.submitted_at)
  from joined j
  join users u on u.id = j.reviewer_id
  where is_staff()
  group by u.id, u.full_name, u.email, u.role
  order by u.full_name;
$$;

revoke all on function reviewer_progress(uuid) from public, anon;
grant execute on function reviewer_progress(uuid) to authenticated;

-- 6. Demographic breakdown iterates the cohort stages. Drop `final_round` so the
--    breakdown stops emitting an empty (or duplicate) Final Round bucket.
create or replace function get_demographics_breakdown(p_cycle uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  target_cycle_id uuid;
  result          jsonb;
begin
  if not current_role_is('admin') then
    raise exception 'only administrators may view demographic breakdowns' using errcode = '42501';
  end if;

  if p_cycle is not null then
    select id into target_cycle_id from cycles where id = p_cycle;
  else
    select id into target_cycle_id from cycles where is_active limit 1;
  end if;

  if target_cycle_id is null then
    return jsonb_build_object(
      'ok', false,
      'error', 'No cycle found',
      'cycle_id', null,
      'total_applicants', 0,
      'total_demographics', 0,
      'by_stage', '{}'::jsonb
    );
  end if;

  select jsonb_build_object(
    'ok', true,
    'cycle_id', target_cycle_id,
    'total_applicants', (
      select count(*) from applications where cycle_id = target_cycle_id
    ),
    'total_demographics', (
      select count(distinct d.application_id)
      from demographics d
      join applications a on a.id = d.application_id
      where a.cycle_id = target_cycle_id
    ),
    'by_stage', (
      select jsonb_object_agg(
        st.stage_val,
        jsonb_build_object(
          'applicant_count', (
            select count(*) from applications a
            where a.cycle_id = target_cycle_id and a.stage = st.stage_val::stage
          ),
          'demographics_count', (
            select count(distinct d.application_id)
            from demographics d
            join applications a on a.id = d.application_id
            where a.cycle_id = target_cycle_id and a.stage = st.stage_val::stage
          ),
          'gender', coalesce((
            select jsonb_object_agg(sub.g, sub.cnt)
            from (
              select d.gender::text as g, count(*) as cnt
              from demographics d
              join applications a on a.id = d.application_id
              where a.cycle_id = target_cycle_id and a.stage = st.stage_val::stage
              group by d.gender
            ) sub
          ), '{}'::jsonb),
          'race_ethnicity', coalesce((
            select jsonb_object_agg(sub.r, sub.cnt)
            from (
              select unnest(d.race_ethnicity)::text as r, count(*) as cnt
              from demographics d
              join applications a on a.id = d.application_id
              where a.cycle_id = target_cycle_id and a.stage = st.stage_val::stage
              group by 1
            ) sub
          ), '{}'::jsonb),
          'first_gen', coalesce((
            select jsonb_object_agg(sub.fg, sub.cnt)
            from (
              select d.first_gen::text as fg, count(*) as cnt
              from demographics d
              join applications a on a.id = d.application_id
              where a.cycle_id = target_cycle_id and a.stage = st.stage_val::stage
              group by d.first_gen
            ) sub
          ), '{}'::jsonb),
          'school', coalesce((
            select jsonb_object_agg(sub.sc, sub.cnt)
            from (
              select d.school::text as sc, count(*) as cnt
              from demographics d
              join applications a on a.id = d.application_id
              where a.cycle_id = target_cycle_id and a.stage = st.stage_val::stage
              group by d.school
            ) sub
          ), '{}'::jsonb)
        )
      )
      from (
        select unnest(array[
          'application', 'coffee_chat', 'group_showcase', 'decision'
        ]) as stage_val
      ) st
    )
  ) into result;

  return result;
end;
$$;

revoke all on function get_demographics_breakdown(uuid) from public, anon;
grant execute on function get_demographics_breakdown(uuid) to authenticated;

commit;

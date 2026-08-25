-- 016 — Fix Deliberation stage query to retain advanced candidates in cohort view
--
-- When candidates are advanced from 'application' to 'coffee_chat', or from
-- 'coffee_chat' to 'group_showcase', they should remain visible in the previous
-- round's Deliberation roster with status 'Advancing' so leadership can track
-- cohort advancement totals, view filters, and reset candidates if needed.

begin;

create or replace function get_stage_deliberation_data(
  p_cycle uuid,
  p_stage stage
)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_cohort_stage  stage;
  v_target_class  smallint;
  v_result        jsonb;
begin
  -- 1. Security Gate: Admin Only
  if not current_role_is('admin') then
    raise exception 'only administrators can access stage deliberation data'
      using errcode = '42501';
  end if;

  -- 2. Collapse final_round into group_showcase cohort gate
  v_cohort_stage := case when p_stage = 'final_round' then 'group_showcase'::stage else p_stage end;

  -- 3. Get target class size
  select target_class_size into v_target_class
  from cycles
  where id = p_cycle;

  if v_target_class is null then
    v_target_class := 12;
  end if;

  -- 4. Single-Query Aggregation including candidates who reached or passed this stage
  with app_list as (
    select
      a.id,
      a.applicant_id,
      a.full_name,
      a.first_name,
      a.middle_name,
      a.last_name,
      a.email,
      a.phone,
      a.grad_year,
      a.standing,
      a.pool,
      a.majors as major,
      a.majors,
      a.minor,
      a.gpa,
      a.gpa_type,
      a.hear_about,
      a.stage,
      a.status,
      a.submitted_at
    from applications a
    where a.cycle_id = p_cycle
      and a.status <> 'withdrawn'
      and (
        (v_cohort_stage = 'application' and a.stage in ('application', 'coffee_chat', 'group_showcase', 'decision')) or
        (v_cohort_stage = 'coffee_chat' and a.stage in ('coffee_chat', 'group_showcase', 'decision')) or
        (v_cohort_stage = 'group_showcase' and a.stage in ('group_showcase', 'decision')) or
        (v_cohort_stage = 'decision' and a.stage = 'decision')
      )
  ),
  app_scores_agg as (
    select
      s.application_id,
      case
        when v_cohort_stage = 'group_showcase' then
          avg(s.mean_score) filter (where s.stage in ('group_showcase', 'final_round') and s.mean_score is not null)
        else
          avg(s.mean_score) filter (where s.stage = v_cohort_stage and s.mean_score is not null)
      end as mean_score,
      case
        when v_cohort_stage = 'group_showcase' then
          min(s.low_score) filter (where s.stage in ('group_showcase', 'final_round') and s.low_score is not null)
        else
          min(s.low_score) filter (where s.stage = v_cohort_stage and s.low_score is not null)
      end as low_score,
      case
        when v_cohort_stage = 'group_showcase' then
          max(s.high_score) filter (where s.stage in ('group_showcase', 'final_round') and s.high_score is not null)
        else
          max(s.high_score) filter (where s.stage = v_cohort_stage and s.high_score is not null)
      end as high_score,
      case
        when v_cohort_stage = 'group_showcase' then
          coalesce(sum(s.complete_reviews) filter (where s.stage in ('group_showcase', 'final_round')), 0)::integer
        else
          coalesce(sum(s.complete_reviews) filter (where s.stage = v_cohort_stage), 0)::integer
      end as complete_reviews
    from application_scores s
    where s.cycle_id = p_cycle
    group by s.application_id
  ),
  app_reviews as (
    select
      r.application_id,
      jsonb_agg(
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
      ) as reviews
    from reviews r
    join users u on u.id = r.reviewer_id
    where r.application_id in (select id from app_list)
    group by r.application_id
  ),
  app_responses as (
    select
      ar.application_id,
      jsonb_agg(
        jsonb_build_object(
          'prompt_id', q.id,
          'prompt', q.prompt,
          'answer', ar.answer
        ) order by q.position
      ) as responses
    from application_responses ar
    join questions q on q.id = ar.question_id
    where ar.application_id in (select id from app_list)
    group by ar.application_id
  ),
  app_docs as (
    select
      d.application_id,
      max(case when d.kind = 'resume' then d.storage_path end) as resume_url,
      max(case when d.kind = 'name_blocked_resume' then d.storage_path end) as name_blocked_resume_url
    from documents d
    where d.application_id in (select id from app_list)
    group by d.application_id
  ),
  app_slots as (
    select
      isl.application_id,
      jsonb_agg(
        jsonb_build_object(
          'id', isl.id,
          'application_id', isl.application_id,
          'stage', isl.stage,
          'scheduled_at', isl.scheduled_at,
          'location', isl.location,
          'interviewer_names', (
            select coalesce(jsonb_agg(u2.full_name), '[]'::jsonb)
            from interview_slot_interviewers isi
            join users u2 on u2.id = isi.interviewer_id
            where isi.slot_id = isl.id
          )
        ) order by isl.scheduled_at
      ) as slots
    from interview_slots isl
    where isl.application_id in (select id from app_list)
    group by isl.application_id
  ),
  app_rankings as (
    select
      ar.application_id,
      jsonb_build_object(
        'application_id', ar.application_id,
        'full_name', ar.full_name,
        'standing', ar.standing,
        'pool', ar.pool,
        'score', ar.score,
        'variance', ar.variance,
        'comparison_count', ar.comparison_count,
        'wins', ar.wins,
        'losses', ar.losses
      ) as ranking
    from application_rankings(p_cycle) ar
    where ar.application_id in (select id from app_list)
  )
  select jsonb_build_object(
    'stage', v_cohort_stage,
    'cycleId', p_cycle,
    'targetClassSize', v_target_class,
    'candidates', coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'application', jsonb_build_object(
              'id', a.id,
              'applicant_id', a.applicant_id,
              'full_name', a.full_name,
              'first_name', a.first_name,
              'middle_name', a.middle_name,
              'last_name', a.last_name,
              'email', a.email,
              'phone', a.phone,
              'grad_year', a.grad_year,
              'standing', a.standing,
              'pool', a.pool,
              'major', a.major,
              'majors', a.majors,
              'minor', a.minor,
              'gpa', a.gpa,
              'gpa_type', a.gpa_type,
              'hear_about', a.hear_about,
              'stage', a.stage,
              'status', a.status,
              'submitted_at', a.submitted_at
            ),
            'ranking', rnk.ranking,
            'meanScore', sco.mean_score,
            'lowScore', sco.low_score,
            'highScore', sco.high_score,
            'reviewsCount', coalesce(sco.complete_reviews, 0),
            'reviews', coalesce(rev.reviews, '[]'::jsonb),
            'responses', coalesce(rsp.responses, '[]'::jsonb),
            'resumeUrl', doc.resume_url,
            'nameBlockedResumeUrl', doc.name_blocked_resume_url,
            'slots', coalesce(slt.slots, '[]'::jsonb)
          ) order by
            case
              when v_cohort_stage = 'application' then (rnk.ranking->>'score')::numeric
              else sco.mean_score
            end desc nulls last,
            a.full_name asc
        )
        from app_list a
        left join app_scores_agg sco on sco.application_id = a.id
        left join app_reviews rev    on rev.application_id = a.id
        left join app_responses rsp  on rsp.application_id = a.id
        left join app_docs doc       on doc.application_id = a.id
        left join app_slots slt      on slt.application_id = a.id
        left join app_rankings rnk   on rnk.application_id = a.id
      ),
      '[]'::jsonb
    )
  ) into v_result;

  return v_result;
end;
$$;

revoke all on function get_stage_deliberation_data(uuid, stage) from public, anon;
grant execute on function get_stage_deliberation_data(uuid, stage) to authenticated;

commit;

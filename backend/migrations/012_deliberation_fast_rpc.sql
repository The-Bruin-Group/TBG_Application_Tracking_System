-- ---------------------------------------------------------------------------
-- Migration 011: High-Performance Backend Deliberation RPC & Batch Mutations
-- ---------------------------------------------------------------------------
--
-- Performance & Transactional Hardening:
-- 1. get_stage_deliberation_data(p_cycle uuid, p_stage stage):
--    Aggregates entire stage cohort roster, consensus scores, reviewer notes,
--    written responses, interview slots, and Bradley-Terry rankings into a single
--    pre-sorted JSONB structure in one atomic database query.
--
-- 2. batch_advance_candidates(p_app_ids uuid[], p_target_stage stage):
--    Atomically advances multiple candidates and writes audit log rows in a single ACID transaction.
--
-- 3. batch_set_candidate_status(p_app_ids uuid[], p_status application_status, p_note text):
--    Atomically sets status for multiple candidates with audit logging.
--
-- 4. reset_candidate_stage_status(p_app_id uuid, p_stage stage):
--    Resets candidate stage/status back to in_progress with audit logging.
--
-- Security:
-- All functions are SECURITY DEFINER with set search_path = public and strictly
-- enforce current_role_is('admin') check at entry point.
-- ---------------------------------------------------------------------------

begin;

-- 1. Deliberation Data RPC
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

  -- 4. Single-Query Aggregation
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
      and a.stage = v_cohort_stage
      and a.status <> 'withdrawn'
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
          'interviewer_names', coalesce(
            (
              select jsonb_agg(u.full_name)
              from interview_slot_interviewers isi
              join users u on u.id = isi.user_id
              where isi.slot_id = isl.id
            ),
            '[]'::jsonb
          )
        ) order by isl.scheduled_at
      ) as slots
    from interview_slots isl
    where isl.application_id in (select id from app_list)
    group by isl.application_id
  ),
  app_assignments as (
    select
      ra.application_id,
      jsonb_agg(ra.reviewer_id) as assigned_reviewer_ids
    from review_assignments ra
    where ra.application_id in (select id from app_list)
    group by ra.application_id
  ),
  app_rankings as (
    select
      rk.application_id,
      rk.pool,
      rk.rank,
      rk.score,
      rk.wins,
      rk.losses,
      rk.comparison_count,
      rk.uncertainty
    from application_rankings(p_cycle) rk
  )
  select jsonb_build_object(
    'stage', v_cohort_stage,
    'cycleId', p_cycle,
    'targetClassSize', v_target_class,
    'candidates', coalesce(
      jsonb_agg(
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
            'submitted_at', a.submitted_at,
            'stage', a.stage,
            'status', a.status,
            'resume_url', coalesce(d.resume_url, ''),
            'name_blocked_resume_url', d.name_blocked_resume_url,
            'responses', coalesce(resp.responses, '[]'::jsonb),
            'assigned_reviewer_ids', coalesce(asg.assigned_reviewer_ids, '[]'::jsonb)
          ),
          'ranking', case
            when rk.application_id is not null then jsonb_build_object(
              'application_id', rk.application_id,
              'pool', rk.pool,
              'rank', rk.rank,
              'score', rk.score,
              'wins', rk.wins,
              'losses', rk.losses,
              'comparison_count', rk.comparison_count,
              'uncertainty', rk.uncertainty
            )
            else null
          end,
          'meanScore', sc.mean_score,
          'lowScore', sc.low_score,
          'highScore', sc.high_score,
          'reviewsCount', coalesce(sc.complete_reviews, 0),
          'reviews', coalesce(rev.reviews, '[]'::jsonb),
          'slots', coalesce(sl.slots, '[]'::jsonb),
          'responses', coalesce(resp.responses, '[]'::jsonb),
          'resumeUrl', d.resume_url,
          'nameBlockedResumeUrl', d.name_blocked_resume_url
        )
        order by
          case when v_cohort_stage = 'application' then coalesce(rk.score, -1) end desc nulls last,
          case when v_cohort_stage <> 'application' then coalesce(sc.mean_score, -1) end desc nulls last,
          a.full_name asc
      ),
      '[]'::jsonb
    )
  ) into v_result
  from app_list a
  left join app_scores_agg sc on sc.application_id = a.id
  left join app_reviews rev on rev.application_id = a.id
  left join app_responses resp on resp.application_id = a.id
  left join app_docs d on d.application_id = a.id
  left join app_slots sl on sl.application_id = a.id
  left join app_assignments asg on asg.application_id = a.id
  left join app_rankings rk on rk.application_id = a.id;

  return v_result;
end;
$$;

revoke all on function get_stage_deliberation_data(uuid, stage) from public, anon;
grant execute on function get_stage_deliberation_data(uuid, stage) to authenticated;

-- 2. Batch Advance Candidates
create or replace function batch_advance_candidates(
  p_app_ids       uuid[],
  p_target_stage  stage
)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_cohort_target stage;
  v_actor_id      uuid;
  v_count         integer := 0;
  v_rec           record;
begin
  if not current_role_is('admin') then
    raise exception 'only administrators can batch advance candidates'
      using errcode = '42501';
  end if;

  if p_app_ids is null or array_length(p_app_ids, 1) is null or array_length(p_app_ids, 1) = 0 then
    return 0;
  end if;

  v_cohort_target := case when p_target_stage = 'final_round' then 'group_showcase'::stage else p_target_stage end;
  v_actor_id := auth.uid();

  for v_rec in (
    select id, stage, status
    from applications
    where id = any(p_app_ids)
  ) loop
    update applications
    set stage = v_cohort_target,
        status = 'in_progress',
        updated_at = now()
    where id = v_rec.id;

    insert into application_events (
      application_id,
      actor_id,
      from_stage,
      to_stage,
      from_status,
      to_status,
      note
    ) values (
      v_rec.id,
      v_actor_id,
      v_rec.stage,
      v_cohort_target,
      v_rec.status,
      'in_progress',
      'Deliberation RPC: batch advanced to ' || v_cohort_target::text
    );

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

revoke all on function batch_advance_candidates(uuid[], stage) from public, anon;
grant execute on function batch_advance_candidates(uuid[], stage) to authenticated;

-- 3. Batch Set Candidate Status
create or replace function batch_set_candidate_status(
  p_app_ids   uuid[],
  p_status    application_status,
  p_note      text default null
)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_actor_id  uuid;
  v_is_decided boolean;
  v_to_stage  stage;
  v_count     integer := 0;
  v_rec       record;
begin
  if not current_role_is('admin') then
    raise exception 'only administrators can modify candidate status in batch'
      using errcode = '42501';
  end if;

  if p_app_ids is null or array_length(p_app_ids, 1) is null or array_length(p_app_ids, 1) = 0 then
    return 0;
  end if;

  v_is_decided := p_status = 'accepted' or p_status = 'rejected';
  v_actor_id := auth.uid();

  for v_rec in (
    select id, stage, status
    from applications
    where id = any(p_app_ids)
  ) loop
    v_to_stage := case when v_is_decided and v_rec.stage = 'group_showcase' then 'decision'::stage else v_rec.stage end;

    update applications
    set status = p_status,
        stage = v_to_stage,
        updated_at = now()
    where id = v_rec.id;

    insert into application_events (
      application_id,
      actor_id,
      from_stage,
      to_stage,
      from_status,
      to_status,
      note
    ) values (
      v_rec.id,
      v_actor_id,
      v_rec.stage,
      v_to_stage,
      v_rec.status,
      p_status,
      coalesce(p_note, 'Deliberation RPC: status set to ' || p_status::text)
    );

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

revoke all on function batch_set_candidate_status(uuid[], application_status, text) from public, anon;
grant execute on function batch_set_candidate_status(uuid[], application_status, text) to authenticated;

-- 4. Reset Candidate Status
create or replace function reset_candidate_stage_status(
  p_app_id  uuid,
  p_stage   stage
)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_cohort_stage stage;
  v_actor_id     uuid;
  v_rec          record;
begin
  if not current_role_is('admin') then
    raise exception 'only administrators can reset candidate status'
      using errcode = '42501';
  end if;

  v_cohort_stage := case when p_stage = 'final_round' then 'group_showcase'::stage else p_stage end;
  v_actor_id := auth.uid();

  select id, stage, status into v_rec
  from applications
  where id = p_app_id;

  if v_rec.id is null then
    return false;
  end if;

  update applications
  set stage = v_cohort_stage,
      status = 'in_progress',
      updated_at = now()
  where id = p_app_id;

  insert into application_events (
    application_id,
    actor_id,
    from_stage,
    to_stage,
    from_status,
    to_status,
    note
  ) values (
    p_app_id,
    v_actor_id,
    v_rec.stage,
    v_cohort_stage,
    v_rec.status,
    'in_progress',
    'Deliberation RPC: reset to ' || v_cohort_stage::text || ' in_progress'
  );

  return true;
end;
$$;

revoke all on function reset_candidate_stage_status(uuid, stage) from public, anon;
grant execute on function reset_candidate_stage_status(uuid, stage) to authenticated;

commit;

-- 019 — Split deliberation payload: lean roster + per-candidate detail
--
-- The cohort roster RPC (get_stage_deliberation_data) previously embedded every
-- candidate's full essay `responses` and full `reviews` (including free-text
-- `note_fields`) for the entire stage. Opening Deliberation for a 100+ person
-- cohort therefore shipped every applicant's complete essay text up front, even
-- though the UI only renders essays/reviews for the one selected candidate.
--
-- This migration:
--   1. Trims the roster RPC to the fields the list view actually needs
--      (identity, ranking, consensus scores, reviewsCount). It drops the
--      responses, reviews, and document CTEs. `reviewsCount` is unaffected —
--      it comes from application_scores, not the reviews CTE.
--   2. Adds get_candidate_deliberation_detail(p_app), which returns one
--      candidate's reviews, essay responses, and raw resume storage paths. The
--      client signs those paths (SQL can't mint Storage signed URLs) and loads
--      this lazily when a candidate is selected.

begin;

-- ---------------------------------------------------------------------------
-- 1. Lean roster RPC
-- ---------------------------------------------------------------------------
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
  -- Security Gate: Admin Only
  if not current_role_is('admin') then
    raise exception 'only administrators can access stage deliberation data'
      using errcode = '42501';
  end if;

  -- Collapse final_round into group_showcase cohort gate
  v_cohort_stage := case when p_stage = 'final_round' then 'group_showcase'::stage else p_stage end;

  select target_class_size into v_target_class
  from cycles
  where id = p_cycle;

  if v_target_class is null then
    v_target_class := 12;
  end if;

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

-- ---------------------------------------------------------------------------
-- 2. Per-candidate detail RPC (loaded on selection)
-- ---------------------------------------------------------------------------
-- Returns the heavy, one-candidate-at-a-time payload: reviewer feedback, essay
-- responses, and raw resume storage paths. Storage signed URLs are minted
-- client-side, so paths are returned verbatim here.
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

commit;

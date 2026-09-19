-- Return each candidate's cohort from get_stage_deliberation_data.
--
-- The Deliberation roster filters and labels candidates by grade cohort, but this
-- function selected `standing` and `pool` and never `cohort` (added to
-- applications in 0973a84, after this column list was written). With the field
-- missing, choosing any cohort in the roster's filter hid every candidate, and
-- each roster row's cohort label rendered blank.
--
-- Signature unchanged, so `create or replace` keeps the existing grants
-- (service_role only). Additive: the current Worker passes the extra key
-- through untouched, so this is safe to apply before or after the Worker deploy.

begin;

create or replace function get_stage_deliberation_data(
  p_cycle uuid,
  p_stage stage
)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_cohort_stage  stage;
  v_result        jsonb;
begin
  -- Collapse final_round into group_showcase cohort gate
  v_cohort_stage := case when p_stage = 'final_round' then 'group_showcase'::stage else p_stage end;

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
      a.cohort,
      a.pool,
      a.majors as major,
      a.majors,
      a.minor,
      a.gpa,
      a.gpa_type,
      a.hear_about,
      a.stage,
      a.status,
      a.submitted_at,
      a.decision_notified_at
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
  app_rankings as (
    select
      ar.application_id,
      -- Mirrors application_rankings()'s actual return columns, which are also
      -- exactly the client's RankingRow. It has no full_name/standing (those
      -- come from the application object beside this one) and its spread column
      -- is `uncertainty`, not `variance`.
      jsonb_build_object(
        'application_id', ar.application_id,
        'pool', ar.pool,
        'rank', ar.rank,
        'score', ar.score,
        'wins', ar.wins,
        'losses', ar.losses,
        'comparison_count', ar.comparison_count,
        'uncertainty', ar.uncertainty
      ) as ranking
    from application_rankings(p_cycle) ar
    where ar.application_id in (select id from app_list)
  )
  select jsonb_build_object(
    'stage', v_cohort_stage,
    'cycleId', p_cycle,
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
              'cohort', a.cohort,
              'pool', a.pool,
              'major', a.major,
              'majors', a.majors,
              'minor', a.minor,
              'gpa', a.gpa,
              'gpa_type', a.gpa_type,
              'hear_about', a.hear_about,
              'stage', a.stage,
              'status', a.status,
              'submitted_at', a.submitted_at,
              'decision_notified_at', a.decision_notified_at
            ),
            'ranking', rnk.ranking,
            'meanScore', sco.mean_score,
            'lowScore', sco.low_score,
            'highScore', sco.high_score,
            'reviewsCount', coalesce(sco.complete_reviews, 0)
          ) order by
            case
              when v_cohort_stage = 'application' then (rnk.ranking->>'score')::numeric
              else sco.mean_score
            end desc nulls last,
            a.full_name asc
        )
        from app_list a
        left join app_scores_agg sco on sco.application_id = a.id
        left join app_rankings rnk   on rnk.application_id = a.id
      ),
      '[]'::jsonb
    )
  ) into v_result;

  return v_result;
end;
$$;

commit;

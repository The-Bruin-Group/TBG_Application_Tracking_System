-- ===========================================================================
-- Less work for Deliberation and the admin home.
--
--   1. The Deliberation roster worked out the resume round's rankings in every
--      round, which was nearly all of its time. Only the resume round shows
--      them, so only that round works them out now.
--   2. The admin home read every comparison in the cycle to get three counts.
--      resume_round_counts() counts them here instead.
--   3. round_review_notes() fed the word cloud, which is gone. The Worker that
--      stopped calling it is already live.
-- ===========================================================================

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
    -- Only the resume round is ranked by them, and they are slow to work out,
    -- so in later rounds the function is never run and every ranking is null.
    from application_rankings(p_cycle) ar
    where v_cohort_stage = 'application'
      and ar.application_id in (select id from app_list)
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

-- The admin home's three counts for the resume round, over the people still
-- waiting on a decision in it: how many have been judged in at least one
-- submitted comparison, how many are in no comparison at all, and how many of
-- the cycle's comparisons are not submitted yet.
create or replace function resume_round_counts(p_cycle uuid)
returns table (reviewed integer, unassigned integer, drafts integer)
language sql stable security definer set search_path = public as $$
  with compared as (
    select side.application_id,
           bool_or(c.submitted_at is not null and c.winner_application_id is not null) as judged
      from pairwise_comparisons c
     cross join lateral (values (c.application_a_id), (c.application_b_id)) side(application_id)
     where c.cycle_id = p_cycle
     group by side.application_id
  )
  select (count(*) filter (where compared.judged))::integer,
         (count(*) filter (where compared.application_id is null))::integer,
         (select count(*) from pairwise_comparisons c where c.cycle_id = p_cycle and c.submitted_at is null)::integer
    from applications a
    left join compared on compared.application_id = a.id
   where a.cycle_id = p_cycle
     and a.stage = 'application'
     and a.status not in ('withdrawn', 'accepted', 'rejected');
$$;

revoke all on function resume_round_counts(uuid) from public, anon, authenticated;
grant execute on function resume_round_counts(uuid) to service_role;

drop function if exists round_review_notes(uuid, stage);

commit;

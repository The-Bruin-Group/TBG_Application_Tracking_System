-- Drop target_class_size.
--
-- The column was set once, at cycle creation, and could never be changed again
-- (CycleUpdateSchema only ever accepted current_stage and current_phase). Every
-- consumer was a label: a line on the cycle card, a stat tile, and the
-- "Top N / Below target" column on the final-round rankings table. Nothing
-- filtered, capped, or decided on it — get_stage_deliberation_data read the
-- column and passed it straight back out in its JSON.
--
-- Asking for a class size months before applications close only ever produced a
-- guess, and the guess (12) had spread into four defensive fallbacks across the
-- client and one unreachable branch in this file.
--
-- NOTE: this is a breaking pair with the worker deploy. The worker sends
-- p_target_class_size until it ships. Run them together; do not run this
-- mid-cycle-rollover.

begin;

-- ---------------------------------------------------------------------------
-- 1. Stop returning targetClassSize from the deliberation read.
--    Signature is unchanged, so `create or replace` is enough here.
-- ---------------------------------------------------------------------------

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

-- ---------------------------------------------------------------------------
-- 2. Drop p_target_class_size from create_cycle.
--
--    This one CANNOT be `create or replace`: removing a parameter changes the
--    signature, and Postgres would create a second overload alongside the old
--    function rather than replacing it. PostgREST resolves RPCs by named
--    argument, so two candidates means intermittent PGRST203 ambiguity errors
--    instead of a clean failure. Drop by full signature first.
--
--    Dropping a function also drops its grants, so they are re-applied below
--    against the new signature — without that the function would be created
--    with Postgres' default PUBLIC EXECUTE.
-- ---------------------------------------------------------------------------

drop function if exists create_cycle(
  text, season, smallint, timestamptz, timestamptz, smallint, timestamptz, boolean, uuid
);

create function create_cycle(
  p_name                  text,
  p_season                season,
  p_year                  smallint,
  p_applications_open_at  timestamptz,
  p_applications_close_at timestamptz,
  p_decisions_release_at  timestamptz default null,
  p_activate              boolean default false,
  p_copy_questions_from   uuid default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  new_id     uuid;
  source     uuid;
  copied     integer := 0;
begin

  if coalesce(trim(p_name), '') = '' then
    raise exception 'The cycle needs a name.' using errcode = '22000';
  end if;

  if p_applications_close_at <= p_applications_open_at then
    raise exception 'Applications must close after they open.' using errcode = '22000';
  end if;

  if exists (select 1 from cycles where season = p_season and year = p_year) then
    raise exception 'A % % cycle already exists.', p_season, p_year using errcode = '23505';
  end if;

  insert into cycles (
    name, season, year, current_stage,
    applications_open_at, applications_close_at,
    round_started_at, round_ends_at, decisions_release_at,
    is_active
  ) values (
    trim(p_name), p_season, p_year, 'application',
    p_applications_open_at, p_applications_close_at,
    p_applications_open_at, p_applications_close_at, p_decisions_release_at,
    false
  )
  returning id into new_id;

  -- Prompts: copy the ones given, else the most recent cycle's, else defaults.
  source := coalesce(
    p_copy_questions_from,
    (select c.id from cycles c
      where c.id <> new_id and exists (select 1 from questions q where q.cycle_id = c.id)
      order by c.year desc, c.created_at desc
      limit 1)
  );

  if source is not null then
    insert into questions (cycle_id, key, position, prompt, help_text, is_scored, is_required, word_limit, type, options)
    select new_id, key, position, prompt, help_text, is_scored, is_required, word_limit, type, options
    from questions where cycle_id = source;
    get diagnostics copied = row_count;
  end if;

  if copied = 0 then
    insert into questions (cycle_id, key, position, prompt, is_scored, is_required, word_limit, type, options) values
      (new_id, 'why_tbg', 0, 'Why The Bruin Group?', true, true, 250, 'text', '[]'::jsonb),
      (new_id, 'why_consulting', 1, 'Why Consulting?', true, true, 250, 'text', '[]'::jsonb),
      (new_id, 'fun', 2, 'Tell us something about you that would not show up on a resume.', false, false, 150, 'text', '[]'::jsonb),
      (new_id, 'additional_comments', 3, 'Anything else you would like us to know?', false, false, 200, 'text', '[]'::jsonb);
    copied := 4;
  end if;

  if p_activate then
    update cycles set is_active = false where is_active and id <> new_id;
    update cycles set is_active = true where id = new_id;
  end if;

  return jsonb_build_object(
    'id', new_id,
    'questions_created', copied,
    'copied_from', source,
    'activated', p_activate
  );
end;
$$;

revoke all on function create_cycle(text, season, smallint, timestamptz, timestamptz, timestamptz, boolean, uuid) from public, anon, authenticated;
grant execute on function create_cycle(text, season, smallint, timestamptz, timestamptz, timestamptz, boolean, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Drop the column. No views or foreign keys depend on `cycles`, and the
--    column-level `grant select (...)` from 058 loses this entry automatically.
-- ---------------------------------------------------------------------------

alter table cycles drop column target_class_size;

commit;

-- PostgREST caches function signatures. No migration in this repo issues an
-- explicit reload, so this relies on Supabase's DDL event trigger; if cycle
-- creation 404s after deploy, that cache is why:
--   notify pgrst, 'reload schema';

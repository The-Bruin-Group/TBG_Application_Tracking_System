-- Stage 3c: the database functions stop checking who is calling.
--
-- Since stage 3b only the Worker's service key can execute these functions;
-- the Worker checks the actor first (requireAdmin / requireStaff in
-- server/src/data/, mirroring each function's old rule — admin for the cycle,
-- question, webhook, group and deliberation functions, staff for the scoring
-- reads). Each still opened with `if not current_role_is('admin')` or
-- `if not is_staff()`, which passed for the service role only because of the
-- stage-0 shim (20260911120000). Stage 4 drops that shim with the RLS policies;
-- left in, these checks would then refuse the Worker. So they go now, and the
-- grant is the boundary: F1-F3 in db/tests/test_function_grants.sql pin it.
--
-- reviewer_progress and pairwise_reviewer_progress filtered their whole result
-- on `is_staff()` rather than raising; the filter goes the same way. Nothing
-- else in any of them changes. seed_round_config is re-created only for its
-- comment, which named copy_round_config.
--
-- Dropped, because nothing has ever called them (not the Worker, not the
-- client, in the repo's whole history), and each was one more admin check:
--   * copy_round_config — new cycles copy the rubric in seed_round_config;
--   * get_demographics_breakdown — the Worker aggregates demographics in
--     server/src/data/demographics.ts.
--
-- CREATE OR REPLACE keeps each function's grants, so the service role keeps
-- EXECUTE and no client role regains it.
--
-- db/schema.sql carries the same definitions.

begin;

drop function if exists copy_round_config(uuid, uuid);
drop function if exists get_demographics_breakdown(uuid);

create or replace function activate_cycle(p_cycle uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin

  if not exists (select 1 from cycles where id = p_cycle) then
    raise exception 'No such cycle.' using errcode = '22000';
  end if;

  update cycles set is_active = false where is_active and id <> p_cycle;
  update cycles set is_active = true where id = p_cycle;

  return jsonb_build_object('id', p_cycle, 'active', true);
end;
$$;

create or replace function close_cycle(p_cycle uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin

  if not exists (select 1 from cycles where id = p_cycle) then
    raise exception 'No such cycle.' using errcode = '22000';
  end if;

  update cycles
  set is_active = false,
      updated_at = now()
  where id = p_cycle;

  return jsonb_build_object('id', p_cycle, 'active', false);
end;
$$;

create or replace function create_cycle(
  p_name                  text,
  p_season                season,
  p_year                  smallint,
  p_applications_open_at  timestamptz,
  p_applications_close_at timestamptz,
  p_target_class_size     smallint,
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

  if p_target_class_size <= 0 then
    raise exception 'Target class size must be at least 1.' using errcode = '22000';
  end if;

  if exists (select 1 from cycles where season = p_season and year = p_year) then
    raise exception 'A % % cycle already exists.', p_season, p_year using errcode = '23505';
  end if;

  insert into cycles (
    name, season, year, current_stage,
    applications_open_at, applications_close_at,
    round_started_at, round_ends_at, decisions_release_at,
    target_class_size, is_active
  ) values (
    trim(p_name), p_season, p_year, 'application',
    p_applications_open_at, p_applications_close_at,
    p_applications_open_at, p_applications_close_at, p_decisions_release_at,
    p_target_class_size, false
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

create or replace function delete_cycle(p_cycle uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_paths text[];
begin

  if not exists (select 1 from cycles where id = p_cycle) then
    raise exception 'No such cycle.' using errcode = '22000';
  end if;

  if exists (select 1 from cycles where id = p_cycle and is_active) then
    raise exception 'Close the cycle before deleting it.' using errcode = '42501';
  end if;

  -- Gather storage object paths before deleting the document rows; the caller
  -- removes the bytes through the Storage API using these paths.
  select coalesce(array_agg(d.storage_path), '{}')
    into v_paths
    from documents d
    join applications a on a.id = d.application_id
   where a.cycle_id = p_cycle;

  -- Delete applications first so application_responses cascade away before the
  -- cycle cascade reaches questions.
  delete from applications where cycle_id = p_cycle;

  -- Cascades questions, referrals, pairwise_comparisons, pnm_groups,
  -- round_categories, rubric_bands (all ON DELETE CASCADE).
  delete from cycles where id = p_cycle;

  return jsonb_build_object(
    'id', p_cycle,
    'deleted', true,
    'storage_paths', to_jsonb(v_paths)
  );
end;
$$;

create or replace function get_cycle_webhook_secret(p_cycle uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  target record;
begin

  if p_cycle is not null then
    select id, name, webhook_secret, is_active into target from cycles where id = p_cycle;
  else
    select id, name, webhook_secret, is_active into target from cycles where is_active limit 1;
  end if;

  if target.id is null then
    raise exception 'cycle not found' using errcode = '22000';
  end if;

  return jsonb_build_object(
    'cycle_id', target.id,
    'cycle_name', target.name,
    'is_active', target.is_active,
    'webhook_secret', target.webhook_secret
  );
end;
$$;

create or replace function rotate_cycle_webhook_secret(p_cycle uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  new_secret text;
begin

  new_secret := encode(gen_random_bytes(16), 'hex');

  update cycles set webhook_secret = new_secret where id = p_cycle;

  if not found then
    raise exception 'cycle not found' using errcode = '22000';
  end if;

  return jsonb_build_object('cycle_id', p_cycle, 'webhook_secret', new_secret);
end;
$$;

create or replace function save_cycle_questions(p_cycle uuid, p_questions jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  item     jsonb;
  idx      int := 0;
  keep_ids uuid[] := '{}';
  q_id     uuid;
  new_key  text;
begin

  if p_questions is null or jsonb_typeof(p_questions) <> 'array' then
    raise exception 'p_questions must be a JSON array' using errcode = '22000';
  end if;

  -- Push existing positions out of the way so the unique constraint cannot collide
  update questions set position = position + 1000 where cycle_id = p_cycle;

  for item in select * from jsonb_array_elements(p_questions) loop
    q_id := nullif(item ->> 'id', '')::uuid;

    if q_id is not null and exists (
      select 1 from questions where id = q_id and cycle_id = p_cycle
    ) then
      update questions set
        prompt      = coalesce(nullif(item ->> 'prompt', ''), prompt),
        help_text   = nullif(item ->> 'help_text', ''),
        is_scored   = coalesce((item ->> 'is_scored')::boolean, is_scored),
        is_required = coalesce((item ->> 'is_required')::boolean, is_required),
        word_limit  = nullif(item ->> 'word_limit', '')::smallint,
        type        = coalesce(nullif(item ->> 'type', ''), 'text'),
        options     = coalesce(item -> 'options', '[]'::jsonb),
        position    = idx
      where id = q_id;
      keep_ids := keep_ids || q_id;
    else
      new_key := coalesce(
        nullif(item ->> 'key', ''),
        'q_' || substr(md5(gen_random_uuid()::text), 1, 10)
      );
      insert into questions (
        cycle_id, key, position, prompt, help_text, is_scored, is_required, word_limit, type, options
      ) values (
        p_cycle,
        new_key,
        idx,
        coalesce(nullif(item ->> 'prompt', ''), 'Untitled prompt'),
        nullif(item ->> 'help_text', ''),
        coalesce((item ->> 'is_scored')::boolean, true),
        coalesce((item ->> 'is_required')::boolean, true),
        nullif(item ->> 'word_limit', '')::smallint,
        coalesce(nullif(item ->> 'type', ''), 'text'),
        coalesce(item -> 'options', '[]'::jsonb)
      ) returning id into q_id;
      keep_ids := keep_ids || q_id;
    end if;

    idx := idx + 1;
  end loop;

  delete from questions where cycle_id = p_cycle and not (id = any(keep_ids));

  return (
    select coalesce(jsonb_agg(to_jsonb(q) order by q.position), '[]'::jsonb)
    from questions q where q.cycle_id = p_cycle
  );
end;
$$;

create or replace function update_cycle_field_config(p_cycle uuid, p_config jsonb)
returns void
language plpgsql security definer set search_path = public as $$
begin

  update cycles set field_config = p_config where id = p_cycle;
end;
$$;

create or replace function generate_pnm_groups(
  p_cycle uuid,
  p_stage stage,
  p_size integer default 5
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  freshman_ids uuid[] := '{}';
  sophomore_ids uuid[] := '{}';
  batch uuid[];
  group_id uuid;
  group_n integer := 0;
  created_n integer := 0;
  assigned_n integer := 0;
  label_prefix text;
  
  n_fresh integer;
  g_fresh integer;
  base_fresh integer;
  extra_fresh integer;
  take_fresh integer;
  i integer;

  n_soph integer;
  g_soph integer;
  base_soph integer;
  extra_soph integer;
  take_soph integer;
  v_phase round_phase;
begin

  select current_phase into v_phase from cycles where id = p_cycle;

  if v_phase is distinct from 'setup' then
    raise exception 'groups can only be generated during the setup phase' using errcode = 'P0001';
  end if;

  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups can only be generated for coffee_chat or group_showcase';
  end if;

  if p_size < 2 or p_size > 12 then
    raise exception 'group size must be between 2 and 12, got %', p_size;
  end if;

  if exists (select 1 from pnm_groups where cycle_id = p_cycle and stage = p_stage) then
    raise exception 'groups already exist for this cycle and stage';
  end if;

  label_prefix := case
    when p_stage = 'coffee_chat' then 'Coffee Chat Group '
    else 'Group Showcase Group '
  end;

  select coalesce(array_agg(id order by random()), '{}')
    into freshman_ids
  from applications
  where cycle_id = p_cycle
    and stage = p_stage
    and status <> 'withdrawn'
    and pool = 'freshman';

  select coalesce(array_agg(id order by random()), '{}')
    into sophomore_ids
  from applications
  where cycle_id = p_cycle
    and stage = p_stage
    and status <> 'withdrawn'
    and pool = 'sophomore_plus';

  -- 1. Balanced partitioning for pure Freshman groups
  n_fresh := coalesce(array_length(freshman_ids, 1), 0);
  if n_fresh > 0 then
    g_fresh := greatest(1, round(n_fresh::numeric / p_size::numeric)::integer);
    base_fresh := n_fresh / g_fresh;
    extra_fresh := n_fresh % g_fresh;

    for i in 1..g_fresh loop
      take_fresh := case when i <= extra_fresh then base_fresh + 1 else base_fresh end;
      batch := freshman_ids[1:take_fresh];
      freshman_ids := freshman_ids[take_fresh + 1:coalesce(array_length(freshman_ids, 1), 0)];
      group_n := group_n + 1;

      insert into pnm_groups (cycle_id, stage, label, pool, capacity)
      values (p_cycle, p_stage, label_prefix || group_n, 'freshman', greatest(p_size, take_fresh))
      returning id into group_id;

      insert into pnm_group_members (group_id, stage, application_id)
      select group_id, p_stage, unnest(batch);

      created_n := created_n + 1;
      assigned_n := assigned_n + coalesce(array_length(batch, 1), 0);
    end loop;
  end if;

  -- 2. Balanced partitioning for pure Sophomore+ groups
  n_soph := coalesce(array_length(sophomore_ids, 1), 0);
  if n_soph > 0 then
    g_soph := greatest(1, round(n_soph::numeric / p_size::numeric)::integer);
    base_soph := n_soph / g_soph;
    extra_soph := n_soph % g_soph;

    for i in 1..g_soph loop
      take_soph := case when i <= extra_soph then base_soph + 1 else base_soph end;
      batch := sophomore_ids[1:take_soph];
      sophomore_ids := sophomore_ids[take_soph + 1:coalesce(array_length(sophomore_ids, 1), 0)];
      group_n := group_n + 1;

      insert into pnm_groups (cycle_id, stage, label, pool, capacity)
      values (p_cycle, p_stage, label_prefix || group_n, 'sophomore_plus', greatest(p_size, take_soph))
      returning id into group_id;

      insert into pnm_group_members (group_id, stage, application_id)
      select group_id, p_stage, unnest(batch);

      created_n := created_n + 1;
      assigned_n := assigned_n + coalesce(array_length(batch, 1), 0);
    end loop;
  end if;

  return jsonb_build_object(
    'groups_created', created_n,
    'applicants_assigned', assigned_n
  );
end;
$$;

create or replace function reset_pnm_groups(p_cycle uuid, p_stage stage)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  removed_n integer := 0;
begin

  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups only exist for coffee_chat or group_showcase';
  end if;

  delete from review_assignments ra
  using applications a
  where ra.application_id = a.id
    and a.cycle_id = p_cycle
    and ra.stage = p_stage;

  with deleted as (
    delete from pnm_groups
    where cycle_id = p_cycle and stage = p_stage
    returning 1
  )
  select count(*) into removed_n from deleted;

  return jsonb_build_object('groups_removed', removed_n);
end;
$$;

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

create or replace function get_candidate_deliberation_detail(
  p_app uuid
)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_result jsonb;
begin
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

create or replace function deliberation_scores_adjusted(p_cycle uuid, p_stage stage)
returns table (
  application_id uuid,
  raw_mean       numeric,
  adjusted_mean  numeric,
  adjustment     numeric,
  n_reviews      integer,
  low_score      numeric,
  high_score     numeric
)
language plpgsql stable security definer set search_path = public as $$
declare
  v_app_ids   uuid[];
  v_voter_ids uuid[];
  v_oa        integer[];          -- observation -> candidate index
  v_ovr       integer[];          -- observation -> voter index
  v_ov        double precision[]; -- observation -> score
  n           integer;            -- candidates
  nr          integer;            -- voters
  m           integer;            -- observations
  mu          double precision;
  c           double precision[]; -- candidate effects
  r           double precision[]; -- voter effects
  c_sum       double precision[];
  c_cnt       integer[];
  r_sum       double precision[];
  r_cnt       integer[];
  it          integer;
  k           integer;
  i           integer;
  rmean       double precision;
  lambda      constant double precision := 1.0; -- voter-effect shrinkage
  iters       constant integer          := 100;
begin

  select array_agg(distinct dv.application_id order by dv.application_id)
    into v_app_ids
  from deliberation_votes dv
  where dv.cycle_id = p_cycle and dv.stage = p_stage;

  n := coalesce(array_length(v_app_ids, 1), 0);
  if n = 0 then
    return;
  end if;

  select array_agg(distinct dv.user_id order by dv.user_id)
    into v_voter_ids
  from deliberation_votes dv
  where dv.cycle_id = p_cycle and dv.stage = p_stage;
  nr := coalesce(array_length(v_voter_ids, 1), 0);

  with obs as (
    select
      array_position(v_app_ids, dv.application_id) as oa,
      array_position(v_voter_ids, dv.user_id)       as ovr,
      (dv.score)::double precision                  as s
    from deliberation_votes dv
    where dv.cycle_id = p_cycle and dv.stage = p_stage
  )
  select
    coalesce(array_agg(oa),  '{}'::integer[]),
    coalesce(array_agg(ovr), '{}'::integer[]),
    coalesce(array_agg(s),   '{}'::double precision[])
    into v_oa, v_ovr, v_ov
  from obs;

  m := coalesce(array_length(v_ov, 1), 0);
  if m = 0 then
    return;
  end if;

  select avg(val) into mu from unnest(v_ov) as val;

  c := array_fill(0.0::double precision, array[n]);
  r := array_fill(0.0::double precision, array[nr]);

  for it in 1..iters loop
    c_sum := array_fill(0.0::double precision, array[n]);
    c_cnt := array_fill(0, array[n]);
    for k in 1..m loop
      c_sum[v_oa[k]] := c_sum[v_oa[k]] + (v_ov[k] - mu - r[v_ovr[k]]);
      c_cnt[v_oa[k]] := c_cnt[v_oa[k]] + 1;
    end loop;
    for i in 1..n loop
      if c_cnt[i] > 0 then
        c[i] := c_sum[i] / c_cnt[i];
      end if;
    end loop;

    r_sum := array_fill(0.0::double precision, array[nr]);
    r_cnt := array_fill(0, array[nr]);
    for k in 1..m loop
      r_sum[v_ovr[k]] := r_sum[v_ovr[k]] + (v_ov[k] - mu - c[v_oa[k]]);
      r_cnt[v_ovr[k]] := r_cnt[v_ovr[k]] + 1;
    end loop;
    for i in 1..nr loop
      r[i] := r_sum[i] / (r_cnt[i] + lambda);
    end loop;

    select avg(val) into rmean from unnest(r) as val;
    for i in 1..nr loop
      r[i] := r[i] - coalesce(rmean, 0.0);
    end loop;
  end loop;

  return query
  with stats as (
    select
      dv.application_id,
      avg(dv.score::numeric)   as raw_avg,
      count(*)::integer        as vote_cnt,
      min(dv.score::numeric)   as min_s,
      max(dv.score::numeric)   as max_s
    from deliberation_votes dv
    where dv.cycle_id = p_cycle and dv.stage = p_stage
    group by dv.application_id
  )
  select
    v_app_ids[idx] as application_id,
    round(s.raw_avg, 2) as raw_mean,
    round(greatest(1.0, least(5.0, (mu + c[idx])))::numeric, 2) as adjusted_mean,
    round((greatest(1.0, least(5.0, (mu + c[idx])))::numeric - s.raw_avg), 2) as adjustment,
    s.vote_cnt as n_reviews,
    s.min_s    as low_score,
    s.max_s    as high_score
  from generate_subscripts(v_app_ids, 1) as idx
  join stats s on s.application_id = v_app_ids[idx];
end;
$$;

create or replace function application_rankings(
  p_cycle uuid,
  p_pool  applicant_pool default null
)
returns table (
  application_id   uuid,
  pool             applicant_pool,
  rank             integer,
  score            numeric,
  wins             integer,
  losses           integer,
  comparison_count integer,
  uncertainty      numeric
)
language plpgsql stable security definer set search_path = public as $$
declare
  pools      applicant_pool[];
  pool_name  applicant_pool;
  v_ids      uuid[];
  v_theta    double precision[];
  v_grad     double precision[];
  v_win_idx  integer[];
  v_lose_idx integer[];
  n          integer;
  m          integer;
  it         integer;
  k          integer;
  i          integer;
  lr         constant double precision := 0.08;
  reg        constant double precision := 0.2;
  iters      constant integer := 200;
  prob       double precision;
  resid      double precision;
  mean_theta double precision;
begin

  -- Results are returned per pool rather than collected in a temp table: a
  -- STABLE function may not write, and rank partitions by pool anyway, so each
  -- pool can be emitted as soon as it is solved.
  pools := case when p_pool is null
                then array['freshman', 'sophomore_plus']::applicant_pool[]
                else array[p_pool] end;

  foreach pool_name in array pools loop
    select array_agg(a.id order by a.id) into v_ids
    from applications a
    where a.cycle_id = p_cycle
      and a.stage = 'application'
      and a.status <> 'withdrawn'
      and a.pool = pool_name;

    n := coalesce(array_length(v_ids, 1), 0);
    continue when n = 0;

    -- Resolve each submitted comparison to a pair of array positions once.
    select
      array_agg(array_position(v_ids, c.winner_application_id)),
      array_agg(array_position(
        v_ids,
        case when c.winner_application_id = c.application_a_id
             then c.application_b_id else c.application_a_id end))
      into v_win_idx, v_lose_idx
    from pairwise_comparisons c
    where c.cycle_id = p_cycle
      and c.pool = pool_name
      and c.submitted_at is not null
      and c.winner_application_id is not null
      and c.application_a_id = any(v_ids)
      and c.application_b_id = any(v_ids);

    m := coalesce(array_length(v_win_idx, 1), 0);

    v_theta := array_fill(0::double precision, array[n]);

    for it in 1..iters loop
      v_grad := array_fill(0::double precision, array[n]);

      for k in 1..m loop
        prob  := 1.0 / (1.0 + exp(v_theta[v_lose_idx[k]] - v_theta[v_win_idx[k]]));
        resid := 1.0 - prob;
        v_grad[v_win_idx[k]]  := v_grad[v_win_idx[k]]  + resid;
        v_grad[v_lose_idx[k]] := v_grad[v_lose_idx[k]] - resid;
      end loop;

      for i in 1..n loop
        v_theta[i] := v_theta[i] + lr * (v_grad[i] - reg * v_theta[i]);
      end loop;
    end loop;

    select avg(t) into mean_theta from unnest(v_theta) t;

    return query
    select
      x.app_id,
      pool_name,
      (row_number() over (
         order by x.sc desc, x.cmp desc, x.app_id
       ))::integer,
      x.sc,
      x.w,
      x.l,
      x.cmp,
      x.unc
    from (
      -- `gs(idx)` rather than `i`: a bare `i` collides with the PL/pgSQL loop
      -- variable of the same name and Postgres refuses the ambiguity.
      select
        v_ids[gs.idx] as app_id,
        (1.0 / (1.0 + exp(-(v_theta[gs.idx] - mean_theta))))::numeric as sc,
        cnt.wins as w,
        cnt.losses as l,
        (cnt.wins + cnt.losses) as cmp,
        (1.0 / sqrt(cnt.wins + cnt.losses + 1))::numeric as unc
      from generate_series(1, n) as gs(idx)
      cross join lateral (
        select
          count(*) filter (where c.winner_application_id = v_ids[gs.idx])::integer as wins,
          count(*) filter (where c.winner_application_id <> v_ids[gs.idx])::integer as losses
        from pairwise_comparisons c
        where c.cycle_id = p_cycle
          and c.pool = pool_name
          and c.submitted_at is not null
          and c.winner_application_id is not null
          and v_ids[gs.idx] in (c.application_a_id, c.application_b_id)
      ) cnt
    ) x;
  end loop;
end;
$$;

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

create or replace function round_review_notes(p_cycle uuid, p_stage stage)
returns table (
  application_id uuid,
  notes          text
)
language plpgsql stable security definer set search_path = public as $$
begin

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
    -- Filter by the round the club is currently running, not the candidate's
    -- cohort stage. During the Final Round event the cohort sits at
    -- `group_showcase` while assignments carry `final_round`, so `ra.stage`
    -- must be reconciled against `cycles.current_stage`, not `a.stage`.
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
  group by u.id, u.full_name, u.email, u.role
  order by u.full_name;
$$;

create or replace function pairwise_reviewer_progress(
  p_cycle uuid,
  p_pool  applicant_pool default null
)
returns table (
  reviewer_id      uuid,
  full_name        text,
  email            text,
  role             role,
  assigned         integer,
  submitted        integer,
  open             integer,
  last_activity_at timestamptz
)
language sql stable security definer set search_path = public as $$
  select
    u.id,
    u.full_name,
    u.email::text,
    u.role,
    count(c.id)::integer,
    count(*) filter (where c.submitted_at is not null)::integer,
    count(*) filter (where c.submitted_at is null)::integer,
    max(c.submitted_at)
  from pairwise_comparisons c
  join users u on u.id = c.reviewer_id
  where c.cycle_id = p_cycle
    and (p_pool is null or c.pool = p_pool)
  group by u.id, u.full_name, u.email, u.role
  order by u.full_name;
$$;

create or replace function seed_round_config() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  source uuid;
begin
  select c.id into source
  from cycles c
  where c.id <> new.id
    and exists (select 1 from round_categories rc where rc.cycle_id = c.id)
  order by c.year desc, c.created_at desc
  limit 1;

  if source is null then
    -- First cycle ever: no sibling to copy from, so lay down the canonical
    -- defaults directly. (Previously this returned early and trusted an
    -- apply-time seed that matched zero rows on a fresh database.)
    perform seed_default_round_config(new.id);
    return new;
  end if;

  -- Copy the sibling cycle's config inline. This runs for every insert path
  -- the comment above promises to serve — the Worker, the SQL editor, an
  -- import, a test fixture — so it checks nothing about the caller.
  insert into round_categories (cycle_id, stage, key, label, position)
  select new.id, stage, key, label, position
  from round_categories where cycle_id = source
  on conflict do nothing;

  insert into rubric_bands (cycle_id, stage, category_key, score, title, detail)
  select new.id, stage, category_key, score, title, detail
  from rubric_bands where cycle_id = source
  on conflict do nothing;

  return new;
end;
$$;

commit;

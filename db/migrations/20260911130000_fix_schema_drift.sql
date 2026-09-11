-- Bring the migrated database in line with db/schema.sql where schema.sql was
-- right and the migrations never caught up. Found by the schema-drift CI check
-- (db/tests/ci/check_schema_drift.sh).
--
-- 1. create_cycle — 043 added `questions.type` and `questions.options` but never
--    updated create_cycle, so a new cycle that copies an earlier cycle's prompts
--    dropped both: multiple-choice questions arrived as plain text with no
--    options. schema.sql's version copies them; this installs it.
--
-- 2. save_cycle_questions — 043's version returns jsonb_agg(...) with no
--    coalesce, which is NULL when the designer removes every prompt. schema.sql's
--    version returns '[]'.
--
-- 3. Leftover overloads. Redefining a function with a different argument list
--    creates a second function rather than replacing the first:
--      * pairwise_reviewer_progress(uuid) — superseded by (uuid, applicant_pool)
--        in 045. The client always passes p_pool, so nothing calls it.
--      * reset_candidate_stage_status(uuid, text) — superseded by (uuid, stage)
--        in 055. SECURITY DEFINER and still executable by PUBLIC; its admin check
--        kept it harmless, but it should not exist. The Worker calls the stage
--        version by name (p_stage), which never resolves to this one.
--
-- Both definitions below are copied verbatim from db/schema.sql.

begin;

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
  if not current_role_is('admin') then
    raise exception 'only an admin may create a cycle' using errcode = '42501';
  end if;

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
revoke all on function create_cycle(text, season, smallint, timestamptz, timestamptz, smallint, timestamptz, boolean, uuid) from public, anon;
grant execute on function create_cycle(text, season, smallint, timestamptz, timestamptz, smallint, timestamptz, boolean, uuid) to authenticated;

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
  if not current_role_is('admin') then
    raise exception 'only administrators may edit the application' using errcode = '42501';
  end if;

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
revoke all on function save_cycle_questions(uuid, jsonb) from public, anon;
grant execute on function save_cycle_questions(uuid, jsonb) to authenticated;

drop function if exists pairwise_reviewer_progress(uuid);
drop function if exists reset_candidate_stage_status(uuid, text);

commit;

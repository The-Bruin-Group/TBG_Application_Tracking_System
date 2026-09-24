-- Questions a name-blind reviewer must not see.
--
-- Every response row reaches every reviewing surface: loadResponses fetches an
-- application's answers and hands the whole set to the pairwise compare screen
-- and the grading queue alike. The compare screen is the name-blind resume
-- round -- candidates are shown as "Candidate A1B2", with the name-blocked
-- resume -- but the answers beside them were never filtered, only the
-- structured fields around them.
--
-- That is fine for the prompts that ask about a candidate's thinking, and it is
-- exactly wrong for the one that asks for anything else we should know: that is
-- where an applicant writes about an illness, a job, or the club they run, and
-- it is the most identifying free text on the form.
--
-- This is deliberately NOT `is_scored`, which already exists and means
-- something else -- whether a reviewer grades the answer. The two are
-- independent: the fun prompt is unscored and should still be read in the blind
-- round, and additional comments must not be. Collapsing them would hide the
-- fun answer from the only round that reads it.
--
-- Default true: a question is visible unless someone says otherwise, so no
-- existing prompt changes behaviour. Only the seeded additional-comments key
-- flips, which is the prompt the flag was added for.

alter table questions
  add column if not exists blind_visible boolean not null default true;

comment on column questions.blind_visible is
  'Whether a name-blind reviewer may read this answer. False for prompts whose answers routinely identify the applicant (additional comments). Independent of is_scored, which decides grading, not visibility.';

update questions set blind_visible = false where key = 'additional_comments';

-- ---------------------------------------------------------------------------
-- Carry the column through the Designer's save and the cycle clone/seed.
-- Both enumerate columns explicitly, so a new one is silently dropped without
-- these: an admin's toggle would appear to save and come back true.
-- ---------------------------------------------------------------------------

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
        blind_visible = coalesce((item ->> 'blind_visible')::boolean, blind_visible),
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
        cycle_id, key, position, prompt, help_text, is_scored, is_required, word_limit, type, options,
        blind_visible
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
        coalesce(item -> 'options', '[]'::jsonb),
        coalesce((item ->> 'blind_visible')::boolean, true)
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

create or replace function create_cycle(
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
    insert into questions (cycle_id, key, position, prompt, help_text, is_scored, is_required, word_limit, type, options, blind_visible)
    select new_id, key, position, prompt, help_text, is_scored, is_required, word_limit, type, options, blind_visible
    from questions where cycle_id = source;
    get diagnostics copied = row_count;
  end if;

  if copied = 0 then
    insert into questions (cycle_id, key, position, prompt, is_scored, is_required, word_limit, type, options, blind_visible) values
      (new_id, 'why_tbg', 0, 'Why The Bruin Group?', true, true, 250, 'text', '[]'::jsonb, true),
      (new_id, 'why_consulting', 1, 'Why Consulting?', true, true, 250, 'text', '[]'::jsonb, true),
      (new_id, 'fun', 2, 'Tell us something about you that would not show up on a resume.', false, false, 150, 'text', '[]'::jsonb, true),
      (new_id, 'additional_comments', 3, 'Anything else you would like us to know?', false, false, 200, 'text', '[]'::jsonb, false);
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

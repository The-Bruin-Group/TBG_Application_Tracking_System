-- One editable application form.
--
-- The designer was two systems: on/off switches for standard fields
-- (cycles.field_config) and an ordered list of prompts (questions). They could not
-- be ordered against each other, and the applicant's steps were fixed in the code.
-- cycles.form_layout now holds the steps and the order of everything in them, and
-- one function saves the whole form.
--
-- Existing cycles keep a null layout, which draws the same three steps as before,
-- so nothing is converted and no applicant's form changes on deploy.
--
-- Answers are also safer. Taking a prompt off the form used to delete everyone's
-- answers to it; an answered question is now archived instead.

begin;

alter table cycles add column form_layout jsonb;

alter table questions add column archived_at timestamptz;
alter table questions drop constraint questions_type_check;
alter table questions add constraint questions_type_check
  check (type in ('text', 'short_text', 'multiple_choice', 'checkbox', 'dropdown', 'link', 'date'));

-- The old designer saved options as they were typed: with stray spaces, repeated, or
-- left over from before a question became a written one. The builder tidies them, and
-- on an answered question that would be refused below as changing its options. So tidy
-- them once here, along with the answers that picked them.
create function pg_temp.tidy(p_text text) returns text language sql immutable as $$
  select regexp_replace(p_text, '^[\s\u00a0\ufeff]+|[\s\u00a0\ufeff]+$', '', 'g');
$$;

update application_responses r
set answer = to_jsonb(t.answer)
from (
  -- A checkbox answer is its options, one per line.
  select a.application_id, a.question_id, string_agg(pg_temp.tidy(l.line), e'\n' order by l.n) as answer
  from application_responses a
  join questions q on q.id = a.question_id and q.type <> 'text'
  cross join lateral string_to_table(a.answer #>> '{}', e'\n') with ordinality as l(line, n)
  where jsonb_typeof(a.answer) = 'string'
  group by a.application_id, a.question_id
) t
where t.application_id = r.application_id and t.question_id = r.question_id
  and t.answer <> r.answer #>> '{}';

update questions q
set options = t.options
from (
  select x.id, coalesce(jsonb_agg(o.option order by o.n) filter (where o.option <> ''), '[]'::jsonb) as options
  from questions x
  left join lateral (
    select pg_temp.tidy(value) as option, min(ordinality) as n
    from jsonb_array_elements_text(x.options) with ordinality
    where x.type <> 'text'
    group by 1
  ) o on true
  group by x.id
) t
where t.id = q.id and t.options <> q.options;

-- Whether anyone has given a question a non-blank answer.
create or replace function question_is_answered(p_question uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from application_responses r
    where r.question_id = p_question and btrim(coalesce(r.answer #>> '{}', '')) <> ''
  );
$$;

revoke all on function question_is_answered(uuid) from public, anon, authenticated, service_role;

-- The form as the builder edits it: its layout and fields, every question, archived ones included, with
-- whether anyone has answered it, and how many people have applied.
create or replace function read_application_form(p_cycle uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'layout', (select form_layout from cycles where id = p_cycle),
    'field_config', (select field_config from cycles where id = p_cycle),
    'applications', (select count(*) from applications where cycle_id = p_cycle),
    'questions', coalesce((
      select jsonb_agg(to_jsonb(q) || jsonb_build_object('answered', question_is_answered(q.id)) order by q.position)
      from questions q where q.cycle_id = p_cycle
    ), '[]'::jsonb)
  );
$$;

revoke all on function read_application_form(uuid) from public, anon, authenticated;
grant execute on function read_application_form(uuid) to service_role;

-- Save a cycle's whole application form in one transaction: the step layout, which
-- standard fields it asks for, and its ordered questions. Questions are matched by
-- `key`, which the layout refers to; the Worker has already checked the two agree.
--
-- Once a question has been answered, what those answers mean is protected here, not
-- only in the browser: its type and existing options stay, and leaving it out of the
-- form archives it. Only a question nobody has answered is deleted.
create or replace function save_application_form(
  p_cycle        uuid,
  p_layout       jsonb,
  p_field_config jsonb,
  p_questions    jsonb
) returns void
language plpgsql security definer set search_path = public as $$
declare
  item     jsonb;
  idx      int := 0;
  q        questions%rowtype;
  v_type   text;
  v_opts   jsonb;
begin
  perform 1 from cycles where id = p_cycle for update;
  if not found then
    raise exception 'No such cycle.' using errcode = '22000';
  end if;

  -- Out of the way, so renumbering cannot collide with unique (cycle_id, position).
  update questions set position = position + 1000 where cycle_id = p_cycle;

  for item in select * from jsonb_array_elements(p_questions) loop
    v_type := item ->> 'type';
    v_opts := coalesce(item -> 'options', '[]'::jsonb);

    select * into q from questions where cycle_id = p_cycle and key = item ->> 'key';
    if found and question_is_answered(q.id) then
      if q.type <> v_type then
        raise exception 'People have answered "%", so its answer type can''t change.', q.prompt using errcode = '22000';
      end if;
      if not v_opts @> q.options then
        raise exception 'People have answered "%", so its options can be added to but not changed or removed.', q.prompt
          using errcode = '22000';
      end if;
    end if;

    insert into questions (
      cycle_id, key, position, prompt, help_text, is_required, blind_visible, word_limit, type, options
    ) values (
      p_cycle, item ->> 'key', idx, item ->> 'prompt', nullif(item ->> 'help_text', ''),
      (item ->> 'is_required')::boolean, (item ->> 'blind_visible')::boolean,
      (item ->> 'word_limit')::smallint, v_type, v_opts
    )
    on conflict (cycle_id, key) do update set
      position = excluded.position, prompt = excluded.prompt, help_text = excluded.help_text,
      is_required = excluded.is_required, blind_visible = excluded.blind_visible,
      word_limit = excluded.word_limit, type = excluded.type, options = excluded.options,
      archived_at = null;
    idx := idx + 1;
  end loop;

  delete from questions
  where cycle_id = p_cycle and position >= 1000 and not question_is_answered(id);

  -- What is left at 1000 and up was answered and then taken off the form.
  update questions x
  set archived_at = coalesce(x.archived_at, now()), position = idx + r.n
  from (
    select id, (row_number() over (order by position) - 1)::int as n
    from questions where cycle_id = p_cycle and position >= 1000
  ) r
  where x.id = r.id;

  update cycles set form_layout = p_layout, field_config = p_field_config where id = p_cycle;
end;
$$;

revoke all on function save_application_form(uuid, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function save_application_form(uuid, jsonb, jsonb, jsonb) to service_role;

drop function save_cycle_questions(uuid, jsonb);
drop function update_cycle_field_config(uuid, jsonb);

-- "How did you hear about us?" was a standard field with fixed options. New forms
-- ask it as an ordinary question, so its options can be edited. A cycle that
-- already has answers in applications.hear_about keeps the standard field.
create or replace function hear_about_as_question(p_cycle uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from applications where cycle_id = p_cycle)
     or exists (select 1 from cycles where id = p_cycle and field_config #>> '{hear_about,enabled}' = 'false') then
    return;
  end if;

  -- Hidden from blind review, as the standard field was.
  insert into questions (cycle_id, key, position, prompt, is_scored, is_required, blind_visible, type, options)
  select p_cycle, 'hear_about', coalesce(max(position), -1) + 1,
         'How did you hear about The Bruin Group?', false, false, false, 'checkbox',
         '["Friend or current member", "TBG Professional Event", "Enormous Activity Fair", "Social media", "Other"]'::jsonb
  from questions where cycle_id = p_cycle
  on conflict (cycle_id, key) do nothing;

  update cycles
  set field_config = field_config || '{"hear_about": {"enabled": false}}'::jsonb
  where id = p_cycle;
end;
$$;

revoke all on function hear_about_as_question(uuid) from public, anon, authenticated, service_role;

-- A new cycle now takes the whole form with it. Only the prompts were copied, so
-- every field an admin had switched off came back on.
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
    from questions where cycle_id = source and archived_at is null;
    get diagnostics copied = row_count;
  end if;

  -- The rest of the form comes with the prompts it was laid out around.
  if copied > 0 then
    update cycles n
    set field_config = c.field_config,
        form_layout = replace(c.form_layout::text, '"hear_about"', '"q:hear_about"')::jsonb
    from cycles c
    where n.id = new_id and c.id = source;
  else
    insert into questions (cycle_id, key, position, prompt, is_scored, is_required, word_limit, type, options, blind_visible) values
      (new_id, 'why_tbg', 0, 'Why The Bruin Group?', true, true, 250, 'text', '[]'::jsonb, true),
      (new_id, 'why_consulting', 1, 'Why Consulting?', true, true, 250, 'text', '[]'::jsonb, true),
      (new_id, 'fun', 2, 'Tell us something about you that would not show up on a resume.', false, false, 150, 'text', '[]'::jsonb, true),
      (new_id, 'additional_comments', 3, 'Anything else you would like us to know?', false, false, 200, 'text', '[]'::jsonb, false);
    copied := 4;
  end if;

  perform hear_about_as_question(new_id);
  select count(*) into copied from questions where cycle_id = new_id;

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

-- Cycles nobody has applied to yet get the editable version.
select hear_about_as_question(id) from cycles;

commit;

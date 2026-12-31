-- Two admins editing the application form: the second save replaced the whole form, so
-- it undid the first without a word. A save now says which version it started from.

-- Changes whenever the form does, and only then: cycles.updated_at also moves when
-- the phase does. Leaves out whether questions are answered, which applicants change.
create or replace function application_form_version(p_cycle uuid) returns text
language sql stable security definer set search_path = public as $$
  select md5(jsonb_build_array(c.form_layout, c.field_config, (
    select jsonb_agg(to_jsonb(q) order by q.position) from questions q where q.cycle_id = p_cycle
  ))::text)
  from cycles c where c.id = p_cycle;
$$;

revoke all on function application_form_version(uuid) from public, anon, authenticated, service_role;

-- The form as the builder edits it: its layout and fields, every question, archived ones included, with
-- whether anyone has answered it, and how many people have applied.
create or replace function read_application_form(p_cycle uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'version', application_form_version(p_cycle),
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

-- A fifth argument makes a new function, so the old one has to go.
drop function save_application_form(uuid, jsonb, jsonb, jsonb);

-- Save a cycle's whole application form in one transaction: the step layout, which
-- standard fields it asks for, and its ordered questions. Questions are matched by
-- `key`, which the layout refers to; the Worker has already checked the two agree.
--
-- Once a question has been answered, what those answers mean is protected here, not
-- only in the browser: its type and existing options stay, and leaving it out of the
-- form archives it. Only a question nobody has answered is deleted.
--
-- `p_seen` is the version the page loaded. If the form has changed since, nothing is
-- saved. Null, from a page opened before this check, saves as it did.
create or replace function save_application_form(
  p_cycle        uuid,
  p_layout       jsonb,
  p_field_config jsonb,
  p_questions    jsonb,
  p_seen         text default null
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
  -- Under the lock, so of two saves at once the second sees the first.
  if p_seen <> application_form_version(p_cycle) then
    raise exception 'This form was changed by someone else since you opened it. Your version is still here.' using errcode = 'PT412';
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

revoke all on function save_application_form(uuid, jsonb, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function save_application_form(uuid, jsonb, jsonb, jsonb, text) to service_role;

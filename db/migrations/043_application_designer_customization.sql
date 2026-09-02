begin;

-- 1. Field config for standard fields
alter table cycles
  add column if not exists field_config jsonb not null default '{}'::jsonb;

-- 2. New question types and options
alter table questions
  add column if not exists type text not null default 'text' check (type in ('text', 'multiple_choice', 'checkbox', 'dropdown')),
  add column if not exists options jsonb not null default '[]'::jsonb;

-- 3. Upgrade responses to jsonb. The existing text default cannot be cast to
-- jsonb automatically, so drop it, change the type, then set a jsonb default.
alter table application_responses
  alter column answer drop default;
alter table application_responses
  alter column answer type jsonb using to_jsonb(answer);
alter table application_responses
  alter column answer set default '""'::jsonb;

-- 3a. The word-count trigger btrim()s the answer, which no longer works now that
-- answer is jsonb (btrim(jsonb) does not exist). Only written text answers have a
-- word count; choice-type answers (JSON strings/arrays) count 0.
create or replace function compute_word_count()
returns trigger as $$
declare
    v_text text;
begin
    v_text := case when jsonb_typeof(new.answer) = 'string' then new.answer #>> '{}' end;
    if v_text is null or btrim(v_text) = '' then
        new.word_count := 0;
    else
        new.word_count := coalesce(array_length(regexp_split_to_array(btrim(v_text), '\s+'), 1), 0);
    end if;
    return new;
end;
$$ language plpgsql;

-- 4. Update save_cycle_questions RPC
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
    select jsonb_agg(to_jsonb(q) order by position)
    from questions q
    where cycle_id = p_cycle
  );
end;
$$;

-- 5. RPC to update field config
create or replace function update_cycle_field_config(p_cycle uuid, p_config jsonb)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') then
    raise exception 'only administrators may edit the cycle configuration' using errcode = '42501';
  end if;

  update cycles set field_config = p_config where id = p_cycle;
end;
$$;

commit;

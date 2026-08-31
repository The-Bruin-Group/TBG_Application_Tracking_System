-- 037 — Retire Google Forms sync + spreadsheet import; add the application designer
--
-- Applications are now collected only through the in-app form, whose prompts an
-- admin designs on the Application screen. This retires the two ingestion paths
-- that predate it:
--   * Google Forms real-time sync (migration 008) — including sync_form_submission,
--     which was executable by `anon`, the config/rotate helpers, and
--     cycles.webhook_secret.
--   * The spreadsheet importer (import_applications, migrations 002 / 004).
-- and adds save_cycle_questions(), the atomic prompt-set editor the designer calls.

begin;

-- ---------------------------------------------------------------------------
-- 1. Remove Google Forms sync
-- ---------------------------------------------------------------------------

drop function if exists sync_form_submission(jsonb, text, uuid);
drop function if exists get_google_form_sync_config(uuid);
drop function if exists rotate_cycle_webhook_secret(uuid);
alter table cycles drop column if exists webhook_secret;

-- ---------------------------------------------------------------------------
-- 2. Remove the spreadsheet importer
-- ---------------------------------------------------------------------------

drop function if exists import_applications(jsonb, boolean, uuid);
drop function if exists import_applications(jsonb, boolean);

-- ---------------------------------------------------------------------------
-- 3. Application designer: save a cycle's prompt set (admin only)
-- ---------------------------------------------------------------------------

-- Replaces the full ordered question set for a cycle in one transaction: updates
-- prompts the admin kept (matched by id), inserts new ones (generating a stable
-- key), deletes prompts the admin removed, and renumbers `position` to array
-- order. Deleting a prompt cascades its application_responses, so the designer
-- warns before removing a prompt that already has answers.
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

  -- Push existing positions out of the way so the unique (cycle_id, position)
  -- constraint cannot collide while we renumber to array order.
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
        position    = idx
      where id = q_id;
      keep_ids := keep_ids || q_id;
    else
      new_key := coalesce(
        nullif(item ->> 'key', ''),
        'q_' || substr(md5(gen_random_uuid()::text), 1, 10)
      );
      insert into questions (
        cycle_id, key, position, prompt, help_text, is_scored, is_required, word_limit
      ) values (
        p_cycle,
        new_key,
        idx,
        coalesce(nullif(item ->> 'prompt', ''), 'Untitled prompt'),
        nullif(item ->> 'help_text', ''),
        coalesce((item ->> 'is_scored')::boolean, true),
        coalesce((item ->> 'is_required')::boolean, true),
        nullif(item ->> 'word_limit', '')::smallint
      )
      returning id into q_id;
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

commit;

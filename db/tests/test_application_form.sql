-- ===========================================================================
-- The application form builder: save_application_form() and what a new cycle
-- takes from the last one.
--
--   A1. Saving stores the layout and fields, and orders questions as sent.
--   A2. A question nobody has answered (a blank answer counts as none) is deleted.
--   A3. An answered question left out is archived, with its answers kept.
--   A4. Saving it again puts it back on the form.
--   A5. An answered question's type can't change.
--   A6. An answered question's options can be added to, not changed or removed.
--   A7. A new cycle copies the layout, the switched-off fields and the questions
--       on the form, but not the archived ones.
--   A8. "How did you hear about us?" is a question on a new cycle, and stays a
--       standard field on a cycle that already has applications. Blind review never
--       shows it.
--   A9. A save from an out-of-date page is refused and changes nothing. What
--       applicants and the cycle's phase do never makes a page out of date.
-- ===========================================================================

begin;

insert into cycles (id, name, season, year, applications_open_at, applications_close_at, field_config)
values ('fb000000-0000-4000-8000-0000000000c1', 'Form', 'fall', 2091, now(), now() + interval '9 days', '{}');
insert into applications (id, cycle_id, first_name, last_name, email, grad_year, standing, majors, gpa, gpa_type)
values ('fb000000-0000-4000-8000-0000000000a1', 'fb000000-0000-4000-8000-0000000000c1',
        'Jo', 'Bruin', 'jo@form.test', 2094, 'freshman', 'Economics', 3.8, 'college');

create function pg_temp.q(p_key text, p_type text default 'text', p_options jsonb default '[]') returns jsonb
language sql as $$
  select jsonb_build_object('key', p_key, 'type', p_type, 'options', p_options, 'prompt', 'Q ' || p_key,
    'help_text', null, 'is_required', true, 'blind_visible', true, 'word_limit', null)
$$;
create function pg_temp.save(p_questions jsonb) returns void language sql as $$
  select save_application_form('fb000000-0000-4000-8000-0000000000c1',
    '{"steps": [{"id": "a", "title": "hear_about", "fields": ["hear_about", "q:why"]}]}',
    '{"phone": {"enabled": false}}', p_questions)
$$;
create function pg_temp.answer(p_key text, p_answer text) returns void language sql as $$
  insert into application_responses (application_id, question_id, answer)
  select 'fb000000-0000-4000-8000-0000000000a1', id, to_jsonb(p_answer)
  from questions where cycle_id = 'fb000000-0000-4000-8000-0000000000c1' and key = p_key
$$;
create function pg_temp.form(p_cycle uuid) returns text language sql as $$
  select string_agg(key || case when archived_at is null then '' else '(archived)' end, ',' order by position)
  from questions where cycle_id = p_cycle
$$;

do $$
declare
  c1 constant uuid := 'fb000000-0000-4000-8000-0000000000c1';
  c2 uuid;
  v text;
  n int;
begin
  perform pg_temp.save(jsonb_build_array(pg_temp.q('why'), pg_temp.q('team', 'dropdown', '["A", "B"]'), pg_temp.q('extra')));
  perform pg_temp.save(jsonb_build_array(pg_temp.q('team', 'dropdown', '["A", "B"]'), pg_temp.q('why'), pg_temp.q('extra')));
  assert pg_temp.form(c1) = 'team,why,extra', 'A1 order: ' || pg_temp.form(c1);
  assert (select field_config #>> '{phone,enabled}' = 'false' and form_layout is not null from cycles where id = c1), 'A1 cycle';
  raise notice '  [PASS] A1';

  perform pg_temp.answer('team', 'A');
  perform pg_temp.answer('why', 'Because.');
  perform pg_temp.answer('extra', '  ');
  perform pg_temp.save(jsonb_build_array(pg_temp.q('team', 'dropdown', '["A", "B"]')));
  assert pg_temp.form(c1) = 'team,why(archived)', 'A2/A3: ' || pg_temp.form(c1);
  select count(*) into n from application_responses where application_id = 'fb000000-0000-4000-8000-0000000000a1';
  assert n = 2, 'A3 answers kept';
  assert (select string_agg((e ->> 'key') || (e ->> 'answered'), ',') = 'teamtrue,whytrue'
          from jsonb_array_elements(read_application_form(c1) -> 'questions') e), 'A3 read';
  raise notice '  [PASS] A2, A3';

  -- Twice, so an already archived question survives another save.
  perform pg_temp.save(jsonb_build_array(pg_temp.q('team', 'dropdown', '["A", "B"]')));
  assert pg_temp.form(c1) = 'team,why(archived)', 'A3 again: ' || pg_temp.form(c1);
  perform pg_temp.save(jsonb_build_array(pg_temp.q('why'), pg_temp.q('team', 'dropdown', '["A", "B"]')));
  assert pg_temp.form(c1) = 'why,team', 'A4: ' || pg_temp.form(c1);
  raise notice '  [PASS] A4';

  begin
    perform pg_temp.save(jsonb_build_array(pg_temp.q('why', 'short_text')));
    raise exception 'A5: the type changed';
  exception when sqlstate '22000' then raise notice '  [PASS] A5';
  end;

  begin
    perform pg_temp.save(jsonb_build_array(pg_temp.q('team', 'dropdown', '["A2", "B"]')));
    raise exception 'A6: an option changed';
  exception when sqlstate '22000' then null;
  end;
  perform pg_temp.save(jsonb_build_array(pg_temp.q('team', 'dropdown', '["C", "A", "B"]')));
  raise notice '  [PASS] A6';

  c2 := (create_cycle('Next', 'winter'::season, 2092::smallint, now(), now() + interval '1 day',
                      p_copy_questions_from => c1) ->> 'id')::uuid;
  assert pg_temp.form(c2) = 'team,hear_about', 'A7: ' || pg_temp.form(c2);
  assert not (select blind_visible from questions where cycle_id = c2 and key = 'hear_about'), 'A8: shown in blind review';
  select form_layout #>> '{steps,0,fields,0}' into v from cycles where id = c2;
  assert v = 'q:hear_about', 'A8 layout: ' || coalesce(v, 'null');
  assert (select field_config = '{"phone": {"enabled": false}, "hear_about": {"enabled": false}}' from cycles where id = c2), 'A7 fields';
  raise notice '  [PASS] A7';

  perform hear_about_as_question(c1);
  assert not exists (select 1 from questions where cycle_id = c1 and key = 'hear_about'), 'A8: converted under applicants';
  raise notice '  [PASS] A8';

  v := read_application_form(c1) ->> 'version';
  perform pg_temp.answer('team', 'B') where not exists (
    select 1 from application_responses r join questions q on q.id = r.question_id where q.cycle_id = c1 and q.key = 'team');
  update application_responses set answer = to_jsonb('B'::text) where application_id = 'fb000000-0000-4000-8000-0000000000a1';
  update cycles set current_phase = 'grading', updated_at = now() + interval '1 hour' where id = c1;
  assert read_application_form(c1) ->> 'version' = v, 'A9: an answer or the phase counted as a change';
  perform save_application_form(c1, '{"steps": []}', '{}', jsonb_build_array(pg_temp.q('team', 'dropdown', '["C", "A", "B"]')), v);
  assert read_application_form(c1) ->> 'version' <> v, 'A9: a save did not count as a change';
  begin
    perform save_application_form(c1, '{"steps": [1]}', '{}', '[]', v);
    raise exception 'A9: an out-of-date save went through';
  exception when sqlstate 'PT412' then null;
  end;
  assert (select form_layout = '{"steps": []}' from cycles where id = c1), 'A9: the refused save changed something';
  raise notice '  [PASS] A9';
  raise notice 'Application form suite complete';
end;
$$;

rollback;

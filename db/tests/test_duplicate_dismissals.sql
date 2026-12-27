-- ===========================================================================
-- duplicate_dismissals (#178): one row per pair, gone with either application.
--
--   D1. A pair can only be stored in one order, so never twice.
--   D2. Deleting an application removes its dismissals.
--   D3. Deleting the admin who dismissed it keeps the dismissal.
--   D4. Keeping one of a dismissed pair is refused, whichever is kept.
--   D5. Keeping one withdraws the other, recording the admin; again is harmless.
--   D6. Then keeping the withdrawn one is refused, so one always remains.
--   D7. A decided application is not withdrawn as a duplicate.
--   D8. Only the service role may call it.
-- ===========================================================================

begin;

insert into cycles (id, name, season, year, current_stage, current_phase, applications_open_at, applications_close_at)
values ('5b000000-0000-4000-8000-0000000000c1', 'Duplicates', 'fall', 2045, 'application', 'setup',
        now() - interval '1 day', now() + interval '9 days');
insert into auth.users (id, email, raw_user_meta_data) values
  ('5b000000-0000-4000-8000-000000000001', 'dup.admin@bruingroup.org', '{"first_name":"Dee","last_name":"Admin"}');
insert into applications (id, cycle_id, first_name, last_name, email, grad_year, standing, majors, gpa, gpa_type)
select ('5b000000-0000-4000-8000-0000000000a' || n)::uuid, '5b000000-0000-4000-8000-0000000000c1',
       'Joe', 'Bruin', 'dup' || n || '@ucla.test', 2048, 'freshman', 'Economics', 3.8, 'college'
  from generate_series(1, 2) n;
insert into duplicate_dismissals (application_a_id, application_b_id, dismissed_by)
values ('5b000000-0000-4000-8000-0000000000a1', '5b000000-0000-4000-8000-0000000000a2',
        '5b000000-0000-4000-8000-000000000001');

do $$
declare
  v_state text;
  v_admin uuid := '5b000000-0000-4000-8000-000000000001';
  v_a uuid := '5b000000-0000-4000-8000-0000000000a1';
  v_b uuid := '5b000000-0000-4000-8000-0000000000a2';
begin
  begin
    perform public.keep_one_duplicate_for_actor(v_a, v_b, v_admin);
  exception when insufficient_privilege then v_state := sqlstate;
  end;
  if v_state is null then raise exception '  [FAIL] D8: called without the service role'; end if;
  raise notice '  [PASS] D8: service role only';
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  for i in 1..2 loop
    v_state := null;
    begin
      perform public.keep_one_duplicate_for_actor(case i when 1 then v_a else v_b end, case i when 1 then v_b else v_a end, v_admin);
    exception when sqlstate 'PT409' then v_state := sqlstate;
    end;
    if v_state is null then raise exception '  [FAIL] D4: a dismissed pair was settled'; end if;
  end loop;
  raise notice '  [PASS] D4: a dismissed pair is left alone';

  delete from duplicate_dismissals;
  update applications set status = 'accepted' where id = v_b;
  v_state := null;
  begin
    perform public.keep_one_duplicate_for_actor(v_a, v_b, v_admin);
  exception when sqlstate 'PT409' then v_state := sqlstate;
  end;
  if v_state is null then raise exception '  [FAIL] D7: a decided application was withdrawn'; end if;
  raise notice '  [PASS] D7: a decided application stays';
  update applications set status = 'in_progress' where id = v_b;

  perform public.keep_one_duplicate_for_actor(v_a, v_b, v_admin);
  perform public.keep_one_duplicate_for_actor(v_a, v_b, v_admin);
  if (select status from applications where id = v_b) <> 'withdrawn'
     or (select count(*) from application_events
          where application_id = v_b and to_status = 'withdrawn' and actor_id = v_admin
            and note = 'Withdrawn by an admin as a duplicate of application ' || v_a) <> 1 then
    raise exception '  [FAIL] D5: the other application was not withdrawn once, by the admin';
  end if;
  raise notice '  [PASS] D5: keeping one withdraws the other';

  v_state := null;
  begin
    perform public.keep_one_duplicate_for_actor(v_b, v_a, v_admin);
  exception when sqlstate 'PT409' then v_state := sqlstate;
  end;
  if v_state is null or (select status from applications where id = v_a) = 'withdrawn' then
    raise exception '  [FAIL] D6: both applications were withdrawn';
  end if;
  raise notice '  [PASS] D6: one application always remains';

  insert into duplicate_dismissals (application_a_id, application_b_id, dismissed_by) values (v_a, v_b, v_admin);
  v_state := null;
  begin
    insert into duplicate_dismissals (application_a_id, application_b_id)
    values ('5b000000-0000-4000-8000-0000000000a2', '5b000000-0000-4000-8000-0000000000a1');
  exception when check_violation then v_state := sqlstate;
  end;
  if v_state is null then raise exception '  [FAIL] D1: a pair was stored the other way round'; end if;
  raise notice '  [PASS] D1: a pair has one order';

  delete from auth.users where id = '5b000000-0000-4000-8000-000000000001';
  if (select count(*) from duplicate_dismissals where dismissed_by is null) <> 1 then
    raise exception '  [FAIL] D3: the dismissal went with the admin';
  end if;
  raise notice '  [PASS] D3: a dismissal outlives the admin who made it';

  delete from applications where id = '5b000000-0000-4000-8000-0000000000a2';
  if exists (select 1 from duplicate_dismissals) then
    raise exception '  [FAIL] D2: a dismissal outlived its application';
  end if;
  raise notice '  [PASS] D2: a dismissal goes with its application';
end;
$$;

rollback;

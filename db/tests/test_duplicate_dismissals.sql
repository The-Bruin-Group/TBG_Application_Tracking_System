-- ===========================================================================
-- duplicate_dismissals (#178): one row per pair, gone with either application.
--
--   D1. A pair can only be stored in one order, so never twice.
--   D2. Deleting an application removes its dismissals.
--   D3. Deleting the admin who dismissed it keeps the dismissal.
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
begin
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

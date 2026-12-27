-- ===========================================================================
-- Signing up (#178): handle_new_user() makes an applicant and nothing more.
--
--   S1. The name comes from the signup form; the role is always applicant.
--   S2. A role or UCLA UID sent with the signup is ignored.
--   S3. With no name, the first name falls back to the start of the email.
--   S4. An imported application with the same email or UID is NOT claimed: the
--       address is not proven to belong to whoever is signing up.
--   S5. Someone imported into one cycle can apply to the next with that email.
--   S6. A second application in the same cycle with that email is refused.
-- ===========================================================================

begin;

insert into cycles (id, name, season, year, current_stage, current_phase,
                    applications_open_at, applications_close_at, is_active)
values
  ('5a000000-0000-4000-8000-0000000000c1', 'Signup Old', 'fall', 2043, 'application', 'setup',
   now() - interval '1 day', now() + interval '9 days', false),
  ('5a000000-0000-4000-8000-0000000000c2', 'Signup New', 'fall', 2044, 'application', 'setup',
   now() - interval '1 day', now() + interval '9 days', false);
update cycles set is_active = false where is_active;
update cycles set is_active = true where id = '5a000000-0000-4000-8000-0000000000c1';

-- Imported before the applicant has an account.
insert into applications (id, cycle_id, applicant_id, first_name, last_name, email, ucla_uid,
                          grad_year, standing, majors, gpa, gpa_type)
values ('5a000000-0000-4000-8000-0000000000a1', '5a000000-0000-4000-8000-0000000000c1', null,
        'Joe', 'Bruin', 'joe@ucla.test', '123456789', 2047, 'freshman', 'Economics', 3.8, 'college');

insert into auth.users (id, email, raw_user_meta_data) values
  ('5a000000-0000-4000-8000-000000000001', 'joe@ucla.test',
     '{"first_name":" Joe ","last_name":"Bruin"}'),
  ('5a000000-0000-4000-8000-000000000002', 'spoof@ucla.test',
     '{"first_name":"Sam","last_name":"Spoof","role":"admin","ucla_uid":"123456789"}'),
  ('5a000000-0000-4000-8000-000000000003', 'nameless@ucla.test', '{}');

do $$
declare
  v_tests integer := 0;
  v_state text;
  u       public.users;
begin
  select * into u from public.users where id = '5a000000-0000-4000-8000-000000000001';
  if u.full_name is distinct from 'Joe Bruin' or u.role <> 'applicant' then
    raise exception '  [FAIL] S1: % / %', u.full_name, u.role;
  end if;
  v_tests := v_tests + 1; raise notice '  [PASS] S1: name from the form, role applicant';

  select * into u from public.users where id = '5a000000-0000-4000-8000-000000000002';
  if u.role <> 'applicant' or u.ucla_uid is not null then
    raise exception '  [FAIL] S2: % / %', u.role, u.ucla_uid;
  end if;
  v_tests := v_tests + 1; raise notice '  [PASS] S2: a role or UID sent with the signup is ignored';

  select * into u from public.users where id = '5a000000-0000-4000-8000-000000000003';
  if u.first_name is distinct from 'nameless' or u.last_name is distinct from '' then
    raise exception '  [FAIL] S3: % / %', u.first_name, u.last_name;
  end if;
  v_tests := v_tests + 1; raise notice '  [PASS] S3: no name falls back to the start of the email';

  if (select applicant_id from applications where id = '5a000000-0000-4000-8000-0000000000a1') is not null then
    raise exception '  [FAIL] S4: signing up claimed an imported application';
  end if;
  v_tests := v_tests + 1; raise notice '  [PASS] S4: an imported application is not claimed';

  insert into applications (cycle_id, applicant_id, first_name, last_name, email,
                            grad_year, standing, majors, gpa, gpa_type)
  values ('5a000000-0000-4000-8000-0000000000c2', '5a000000-0000-4000-8000-000000000001',
          'Joe', 'Bruin', 'joe@ucla.test', 2047, 'sophomore', 'Economics', 3.8, 'college');
  v_tests := v_tests + 1; raise notice '  [PASS] S5: someone imported last cycle can apply to the next';

  begin
    insert into applications (cycle_id, applicant_id, first_name, last_name, email,
                              grad_year, standing, majors, gpa, gpa_type)
    values ('5a000000-0000-4000-8000-0000000000c2', '5a000000-0000-4000-8000-000000000002',
            'Sam', 'Spoof', 'JOE@ucla.test', 2047, 'sophomore', 'Economics', 3.8, 'college');
  exception when unique_violation then v_state := sqlstate;
  end;
  if v_state is null then
    raise exception '  [FAIL] S6: a second application with the same email was accepted';
  end if;
  v_tests := v_tests + 1; raise notice '  [PASS] S6: one application per email per cycle';

  raise notice 'Signup suite complete: % / 6 tests PASSED', v_tests;
end;
$$;

rollback;

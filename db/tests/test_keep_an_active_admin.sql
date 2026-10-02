-- ===========================================================================
-- The Bruin Group ATS — "at least one active admin" verification
-- File: db/tests/test_keep_an_active_admin.sql
--
-- users_keep_an_active_admin refuses any change that leaves no active admin.
--   K1. Demoting the only admin is refused, and they stay admin.
--   K2. Deactivating the only admin is refused.
--   K3. Deleting the only admin's auth user (which cascades) is refused.
--   K4. With two admins, demoting one is allowed.
--   K5. One statement that demotes the last admin while promoting another passes.
--   K6. Members and applicants change freely — the trigger only watches admins.
-- The concurrent case (two sessions each demoting one of the last two admins) is
-- serialized by an advisory lock; a single-session suite cannot exercise it.
-- ===========================================================================

begin;

-- The "only admin" cases need this suite's admin to be the only active one. CI
-- builds a fresh database per job and every suite rolls back, so none exist.
do $$
begin
  if exists (select 1 from users where role = 'admin' and is_active) then
    raise exception 'fixture: this suite needs a database with no other active admins';
  end if;
end;
$$;

insert into auth.users (id, email, raw_user_meta_data) values
  ('ad000000-0000-4000-8000-000000000001', 'keep.admin@bruingroup.org',  '{"first_name":"Keep","last_name":"Admin"}'),
  ('ad000000-0000-4000-8000-000000000002', 'keep.member@bruingroup.org', '{"first_name":"Keep","last_name":"Member"}'),
  ('ad000000-0000-4000-8000-000000000003', 'keep.applicant@uclabruin.test', '{"first_name":"Keep","last_name":"Applicant"}');

-- Staff roles are granted by promotion after signup (no allowlist).
update public.users set role = 'admin' where email = 'keep.admin@bruingroup.org';
update public.users set role = 'member' where email = 'keep.member@bruingroup.org';

do $$
declare
  v_admin     uuid := 'ad000000-0000-4000-8000-000000000001';
  v_member    uuid := 'ad000000-0000-4000-8000-000000000002';
  v_applicant uuid := 'ad000000-0000-4000-8000-000000000003';
  v_state     text;
  v_tests     int := 0;
  v_passed    int := 0;
begin
  raise notice '=======================================================';
  raise notice 'Keep-an-active-admin suite';
  raise notice '=======================================================';

  if (select count(*) from users where role = 'admin' and is_active) <> 1 then
    raise exception 'fixture: expected exactly one active admin';
  end if;

  -- Act as the Worker does: the service role. A direct connection is not an
  -- admin, so protect_users_role (a BEFORE trigger) would refuse every role
  -- change first and this suite would never reach the rule under test.
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- K1
  v_tests := v_tests + 1; v_state := null;
  begin
    update users set role = 'member' where id = v_admin;
  exception when others then v_state := sqlstate;
  end;
  if v_state = '23514' and (select role from users where id = v_admin) = 'admin' then
    v_passed := v_passed + 1; raise notice '  [PASS] K1: demoting the only admin is refused';
  else
    raise exception '  [FAIL] K1: sqlstate=%', v_state;
  end if;

  -- K2
  v_tests := v_tests + 1; v_state := null;
  begin
    update users set is_active = false where id = v_admin;
  exception when others then v_state := sqlstate;
  end;
  if v_state = '23514' then
    v_passed := v_passed + 1; raise notice '  [PASS] K2: deactivating the only admin is refused';
  else
    raise exception '  [FAIL] K2: sqlstate=%', v_state;
  end if;

  -- K3
  v_tests := v_tests + 1; v_state := null;
  begin
    delete from auth.users where id = v_admin;
  exception when others then v_state := sqlstate;
  end;
  if v_state = '23514' and exists (select 1 from users where id = v_admin) then
    v_passed := v_passed + 1; raise notice '  [PASS] K3: deleting the only admin (via auth.users cascade) is refused';
  else
    raise exception '  [FAIL] K3: sqlstate=%', v_state;
  end if;

  -- K5 (before K4, while there is still one admin)
  v_tests := v_tests + 1; v_state := null;
  begin
    update users set role = case when id = v_admin then 'member'::role else 'admin'::role end
     where id in (v_admin, v_member);
  exception when others then v_state := sqlstate;
  end;
  if v_state is null and (select role from users where id = v_member) = 'admin' then
    v_passed := v_passed + 1; raise notice '  [PASS] K5: a swap in one statement passes';
  else
    raise exception '  [FAIL] K5: sqlstate=%', v_state;
  end if;

  -- K4: promote the original back, then demote one of the two.
  update users set role = 'admin' where id = v_admin;
  v_tests := v_tests + 1; v_state := null;
  begin
    update users set role = 'member' where id = v_member;
  exception when others then v_state := sqlstate;
  end;
  if v_state is null then
    v_passed := v_passed + 1; raise notice '  [PASS] K4: with two admins, one can be demoted';
  else
    raise exception '  [FAIL] K4: sqlstate=%', v_state;
  end if;

  -- K6
  v_tests := v_tests + 1; v_state := null;
  begin
    update users set is_active = false where id in (v_member, v_applicant);
    delete from auth.users where id = v_applicant;
  exception when others then v_state := sqlstate;
  end;
  if v_state is null then
    v_passed := v_passed + 1; raise notice '  [PASS] K6: members and applicants change freely';
  else
    raise exception '  [FAIL] K6: sqlstate=%', v_state;
  end if;

  raise notice '=======================================================';
  raise notice 'Keep-an-active-admin suite complete: % / % tests PASSED', v_passed, v_tests;
  raise notice '=======================================================';
  if v_passed <> v_tests then
    raise exception 'Keep-an-active-admin suite failed: % tests failed', v_tests - v_passed;
  end if;
end;
$$;

rollback;

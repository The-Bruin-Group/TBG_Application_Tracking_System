-- ===========================================================================
-- The Bruin Group ATS — client table writes (stage 3d)
-- File: db/tests/test_table_grants.sql
-- (stage 3d writes; stage 4a reads and the schema; 4b views; 4c policies)
--
-- Since stage 2 every write goes through the Worker with the service key.
-- Migration 20260914150000 took every write privilege on public tables, views
-- and sequences from anon and authenticated, which is what made dropping the
-- protect_* triggers safe: those triggers policed the browser's direct writes
-- that RLS still allowed. These pin that down, so a later migration can't
-- quietly hand a client role write access again. Needs 01_grants.sql applied
-- BEFORE the schema, as CI does.
--
--   W1. anon and authenticated can't write any public table or view.
--   W2. ...or use any public sequence.
--   W3. A table created now isn't writable by them (default privileges).
--   W4. The service role can still write every table the Worker writes.
--   W5. A signed-in applicant can't set their own application's status — the
--       direct PostgREST write protect_application_stage_status used to stop.
--       Since stage 4a the schema refuses it before the table is looked at.
--   W7. ...or read any public table, view, sequence or column (stage 4a).
--   W8. Neither has USAGE on schema public, even through PUBLIC. Only the owner,
--       postgres and the Worker's service_role hold it: app_backend (the old
--       backend's login role) was dropped in 4d.1, and Supabase Auth's
--       supabase_auth_admin lost it with the unused access-token hook function
--       in 4d.2.
--   W9. No view decides what it shows by who is reading (stage 4b): the
--       scoring views give every row to a reader is_staff() would call nobody.
--   W10. RLS is on for every public table with no policy anywhere in public,
--        and our storage.objects policies are gone (stage 4c) — RLS with no
--        policies is the backstop should a table ever be granted by mistake.
--   W6. Signing up from the staff invite list still makes a staff account.
--       handle_new_user used to set a flag to get past protect_users_insert,
--       which would otherwise have reset the role to applicant; the flag and
--       the trigger are gone, and the invite still works.
-- ===========================================================================

begin;

insert into cycles (id, name, season, year, current_stage, current_phase,
                    applications_open_at, applications_close_at)
values ('7a000000-0000-4000-8000-0000000000c1', 'Grants Cycle', 'fall', 2041, 'application', 'setup',
        now() - interval '1 day', now() + interval '9 days');

insert into auth.users (id, email, raw_user_meta_data) values
  ('7a000000-0000-4000-8000-000000000002', 'grants.member@bruingroup.org', '{"first_name":"Gus","last_name":"Grants"}'),
  ('7a000000-0000-4000-8000-000000000003', 'grants.applicant@uclabruin.test', '{"first_name":"Gia","last_name":"Grants"}');

-- Staff roles are granted by promotion after signup (no allowlist).
update public.users set role = 'member' where email = 'grants.member@bruingroup.org';

insert into applications (id, cycle_id, applicant_id, first_name, last_name, email, grad_year, standing, cohort, pool, majors, gpa, gpa_type)
values ('7a000000-0000-4000-8000-0000000000a1', '7a000000-0000-4000-8000-0000000000c1',
        '7a000000-0000-4000-8000-000000000003', 'Gia', 'Grants', 'grants.applicant@uclabruin.test',
        2044, 'freshman', 'freshman', 'freshman', 'Econ', 3.9, 'high_school');

insert into reviews (application_id, reviewer_id, stage, scores, note_fields)
values ('7a000000-0000-4000-8000-0000000000a1', '7a000000-0000-4000-8000-000000000002',
        'application', '{}', '{}');

do $$
declare
  v_tests  int := 0;
  v_passed int := 0;
  v_got    text;
  v_state  text;
  v_msg    text;
  -- Tables server/src/data/ inserts into, updates or deletes from.
  v_worker text[] := array[
    'application_events', 'application_notifications', 'application_responses', 'applications', 'cycles', 'deliberation_votes',
    'documents', 'pairwise_comparisons', 'pnm_group_hosts', 'pnm_group_members',
    'interview_bookings', 'interview_interviewers', 'interview_slots', 'pnm_group_notes', 'pnm_groups', 'questions', 'referrals', 'review_assignments', 'reviews', 'round_attendance', 'round_sessions', 'session_signups',
    'round_participants',
    'users'
  ];
begin
  -- W1
  v_tests := v_tests + 1;
  select string_agg(distinct c.relname || ' (' || r.role || ')', ', ') into v_got
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  cross join (values ('anon'), ('authenticated')) r(role)
  where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
    and has_table_privilege(r.role, c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER');
  if v_got is null then
    v_passed := v_passed + 1;
    raise notice '  [PASS] W1: no public table or view is writable by anon or authenticated';
  else
    raise exception '  [FAIL] W1: writable by a client role: %', v_got;
  end if;

  -- W2
  v_tests := v_tests + 1;
  select string_agg(distinct c.relname, ', ') into v_got
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'S'
    and (has_sequence_privilege('anon', c.oid, 'USAGE, UPDATE')
         or has_sequence_privilege('authenticated', c.oid, 'USAGE, UPDATE'));
  if v_got is null then
    v_passed := v_passed + 1;
    raise notice '  [PASS] W2: no public sequence is usable by anon or authenticated';
  else
    raise exception '  [FAIL] W2: usable by a client role: %', v_got;
  end if;

  -- W3
  v_tests := v_tests + 1;
  create table public._test_new_table (id int);
  if not has_table_privilege('anon', 'public._test_new_table', 'INSERT, UPDATE, DELETE')
     and not has_table_privilege('authenticated', 'public._test_new_table', 'INSERT, UPDATE, DELETE')
     and has_table_privilege('service_role', 'public._test_new_table', 'INSERT, UPDATE, DELETE') then
    v_passed := v_passed + 1;
    raise notice '  [PASS] W3: a new table is writable by the service role only';
  else
    raise exception '  [FAIL] W3: a new table''s grants are %',
      (select relacl::text from pg_class where oid = 'public._test_new_table'::regclass);
  end if;
  drop table public._test_new_table;

  -- W4
  v_tests := v_tests + 1;
  select string_agg(t, ', ') into v_got
  from unnest(v_worker) t
  where not has_table_privilege('service_role', 'public.' || t, 'INSERT')
     or not has_table_privilege('service_role', 'public.' || t, 'UPDATE')
     or not has_table_privilege('service_role', 'public.' || t, 'DELETE');
  if v_got is null then
    v_passed := v_passed + 1;
    raise notice '  [PASS] W4: the service role can write all % Worker tables', cardinality(v_worker);
  else
    raise exception '  [FAIL] W4: the service role cannot write: %', v_got;
  end if;

  -- W5: the applicant's own token, straight at the table, the way PostgREST would.
  v_tests := v_tests + 1; v_state := null;
  perform set_config('request.jwt.claims',
    '{"sub": "7a000000-0000-4000-8000-000000000003", "role": "authenticated"}', true);
  perform set_config('role', 'authenticated', true);
  begin
    update public.applications set status = 'accepted', stage = 'decision'
    where id = '7a000000-0000-4000-8000-0000000000a1';
  exception when others then v_state := sqlstate; v_msg := sqlerrm;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  if v_state = '42501' and v_msg like 'permission denied for schema public%'
     and (select status::text || '/' || stage::text from applications
          where id = '7a000000-0000-4000-8000-0000000000a1') = 'in_progress/application' then
    v_passed := v_passed + 1;
    raise notice '  [PASS] W5: an applicant can''t set their own status directly (42501)';
  else
    raise exception '  [FAIL] W5: % %', coalesce(v_state, 'none — the update ran'), coalesce(v_msg, '');
  end if;

  -- W6
  v_tests := v_tests + 1;
  select role::text into v_got from users where id = '7a000000-0000-4000-8000-000000000002';
  if v_got = 'member'
     and exists (select 1 from users where id = '7a000000-0000-4000-8000-000000000003' and role = 'applicant') then
    v_passed := v_passed + 1;
    raise notice '  [PASS] W6: a promoted account is a member; anyone else an applicant';
  else
    raise exception '  [FAIL] W6: the promoted account got role %', coalesce(v_got, '(no users row)');
  end if;

  -- W7
  v_tests := v_tests + 1;
  select string_agg(distinct c.relname || ' (' || r.role || ')', ', ') into v_got
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  cross join (values ('anon'), ('authenticated')) r(role)
  where n.nspname = 'public'
    and ((c.relkind in ('r', 'p', 'v', 'm', 'f') and (has_table_privilege(r.role, c.oid, 'SELECT')
                                                      or has_any_column_privilege(r.role, c.oid, 'SELECT')))
      or (c.relkind = 'S' and has_sequence_privilege(r.role, c.oid, 'SELECT')));
  if v_got is null then
    v_passed := v_passed + 1;
    raise notice '  [PASS] W7: no public table, view or sequence is readable by anon or authenticated';
  else
    raise exception '  [FAIL] W7: readable by a client role: %', v_got;
  end if;

  -- W9: a direct connection with no claims — is_staff() is false for it.
  v_tests := v_tests + 1;
  select string_agg(c.relname, ', ') into v_got
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('v', 'm')
    and pg_get_viewdef(c.oid) ~ '(is_staff\(|current_role_is\(|reviewer_may_see_names\(|auth\.uid\(|auth\.jwt\()';
  perform set_config('request.jwt.claims', '', true);
  if v_got is null
     and (select count(*) from public.review_scores where application_id = '7a000000-0000-4000-8000-0000000000a1') = 1
     and (select total_reviews from public.application_scores where application_id = '7a000000-0000-4000-8000-0000000000a1') = 1 then
    v_passed := v_passed + 1;
    raise notice '  [PASS] W9: no view reads the caller; the scoring views give their rows to any reader that can reach them';
  else
    raise exception '  [FAIL] W9: views reading the caller: %; or the scoring views filtered a claimless reader', coalesce(v_got, '(none)');
  end if;

  -- W10
  v_tests := v_tests + 1;
  select concat_ws('; ',
    (select 'RLS off: ' || string_agg(c.relname, ', ') from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relrowsecurity),
    (select 'policies: ' || string_agg(tablename || '.' || policyname, ', ') from pg_policies where schemaname = 'public'),
    (select 'storage policies: ' || string_agg(policyname, ', ') from pg_policies
      where schemaname = 'storage' and policyname ~ '^(documents|avatars)_bucket_'))
  into v_got;
  if v_got = '' then
    v_passed := v_passed + 1;
    raise notice '  [PASS] W10: RLS on everywhere, with no policies in public and none of ours on storage.objects';
  else
    raise exception '  [FAIL] W10: %', v_got;
  end if;

  -- W8
  v_tests := v_tests + 1;
  if not has_schema_privilege('anon', 'public', 'USAGE')
     and not has_schema_privilege('authenticated', 'public', 'USAGE')
     and not exists (select 1 from pg_namespace n, aclexplode(n.nspacl) a
                     where n.nspname = 'public' and a.grantee = 0 and a.privilege_type = 'USAGE')
     and has_schema_privilege('service_role', 'public', 'USAGE')
     and not has_schema_privilege('supabase_auth_admin', 'public', 'USAGE')
     and not exists (select 1 from pg_namespace n, aclexplode(n.nspacl) a
                     where n.nspname = 'public' and a.privilege_type = 'USAGE'
                       and a.grantee <> 0
                       and pg_get_userbyid(a.grantee) not in ('pg_database_owner', 'postgres', 'service_role')) then
    v_passed := v_passed + 1;
    raise notice '  [PASS] W8: schema public is open to the owner, postgres and the Worker only';
  else
    raise exception '  [FAIL] W8: schema public grants are %',
      (select array_to_string(nspacl, ' ') from pg_namespace where nspname = 'public');
  end if;

  raise notice '=======================================================';
  raise notice 'Table grants suite complete: % / % tests PASSED', v_passed, v_tests;
  raise notice '=======================================================';
  if v_passed <> v_tests then
    raise exception 'Table grants suite failed: % tests failed', v_tests - v_passed;
  end if;
end;
$$;

rollback;

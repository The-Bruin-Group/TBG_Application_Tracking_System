-- ===========================================================================
-- The Bruin Group ATS — pairwise prune / reassign verification
-- File: db/tests/test_pairwise_tools.sql
--
-- prune_pairwise_comparisons and reassign_pairwise_reviewer (migration
-- 20260911170000) replace algorithms that used to run in the Worker. They were
-- checked row-for-row against the old TypeScript on random cycles when ported;
-- this suite pins the rules down on hand-built cases.
--   P1. Prune removes an open comparison only when both candidates keep more
--       than the target, walks in (assigned_at, id) order, never deletes a
--       submitted comparison, and returns the number removed.
--   R1. Reassign skips a target already holding the pair, prefers the lighter
--       load, breaks ties by target order, and leaves submitted rows alone.
--   X1. Called directly by a member (SECURITY INVOKER, so with their own
--       rights), neither changes anything.
-- ===========================================================================

begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('b0000000-0000-4000-8000-000000000001', 'pw.admin@bruingroup.org',  '{"first_name":"PW","last_name":"Admin"}'),
  ('b0000000-0000-4000-8000-000000000002', 'pw.member@bruingroup.org', '{"first_name":"PW","last_name":"Member"}'),
  ('b0000000-0000-4000-8000-000000000003', 'pw.other@bruingroup.org',  '{"first_name":"PW","last_name":"Other"}');

-- Staff roles are granted by promotion after signup (no allowlist).
update public.users set role = 'admin' where email = 'pw.admin@bruingroup.org';
update public.users set role = 'member' where email = 'pw.member@bruingroup.org';
update public.users set role = 'member' where email = 'pw.other@bruingroup.org';

-- Fixture writes the phase and immutability triggers reserve for admins go
-- through as the service role, the way the Worker makes them.
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

insert into cycles (id, name, season, year, current_stage, current_phase,
                    applications_open_at, applications_close_at)
values ('b0000000-0000-4000-8000-0000000000c1', 'Pairwise Tools Cycle', 'spring', 2035, 'application', 'grading',
        now() - interval '9 days', now() - interval '2 days');

-- Four candidates; ids chosen so a < b < c < d, as the table's check requires.
insert into applications (id, cycle_id, first_name, last_name, email, grad_year, standing, cohort, pool, majors, gpa, gpa_type)
select id, 'b0000000-0000-4000-8000-0000000000c1', 'Cand', n, lower(n) || '@pw.test', 2038, 'freshman', 'freshman', 'freshman', 'Econ', 3.5, 'high_school'
from (values ('b0000000-0000-4000-8000-00000000000a'::uuid, 'A'),
             ('b0000000-0000-4000-8000-00000000000b'::uuid, 'B'),
             ('b0000000-0000-4000-8000-00000000000c'::uuid, 'C'),
             ('b0000000-0000-4000-8000-00000000000d'::uuid, 'D')) v(id, n);

do $$
declare
  c_cycle  uuid := 'b0000000-0000-4000-8000-0000000000c1';
  v_admin  uuid := 'b0000000-0000-4000-8000-000000000001';
  v_member uuid := 'b0000000-0000-4000-8000-000000000002';
  v_other  uuid := 'b0000000-0000-4000-8000-000000000003';
  a uuid := 'b0000000-0000-4000-8000-00000000000a';
  b uuid := 'b0000000-0000-4000-8000-00000000000b';
  c uuid := 'b0000000-0000-4000-8000-00000000000c';
  d uuid := 'b0000000-0000-4000-8000-00000000000d';
  v_ab uuid; v_ab2 uuid; v_ac uuid; v_cd uuid;
  v_o1 uuid; v_o2 uuid; v_s uuid;
  v_int integer;
  v_json jsonb;
  v_tests int := 0;
  v_passed int := 0;
begin
  raise notice '=======================================================';
  raise notice 'Pairwise tools suite';
  raise notice '=======================================================';

  -- P1. Coverage: A=3, B=2, C=2, D=1. Target 1: the first A–B goes (A 3→2,
  -- B 2→1); the second A–B then can't (B would drop to 0); C–D can't (D = 1);
  -- the submitted A–C is never a candidate.
  insert into pairwise_comparisons (cycle_id, reviewer_id, pool, application_a_id, application_b_id, assigned_at)
    values (c_cycle, v_member, 'freshman', a, b, '2026-09-01 10:00') returning id into v_ab;
  insert into pairwise_comparisons (cycle_id, reviewer_id, pool, application_a_id, application_b_id, assigned_at)
    values (c_cycle, v_other, 'freshman', a, b, '2026-09-01 11:00') returning id into v_ab2;
  insert into pairwise_comparisons (cycle_id, reviewer_id, pool, application_a_id, application_b_id, winner_application_id, submitted_at, assigned_at)
    values (c_cycle, v_member, 'freshman', a, c, a, now(), '2026-09-01 09:00') returning id into v_ac;
  insert into pairwise_comparisons (cycle_id, reviewer_id, pool, application_a_id, application_b_id, assigned_at)
    values (c_cycle, v_member, 'freshman', c, d, '2026-09-01 12:00') returning id into v_cd;

  -- X1 (prune): a member calling it directly changes nothing.
  v_tests := v_tests + 1;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_member, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_member::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    v_int := prune_pairwise_comparisons(c_cycle, 1);
  exception when others then v_int := null;
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  if coalesce(v_int, 0) = 0 and (select count(*) from pairwise_comparisons where cycle_id = c_cycle) = 4 then
    v_passed := v_passed + 1; raise notice '  [PASS] X1: a member calling prune directly removes nothing';
  else
    raise exception '  [FAIL] X1: member prune returned % and left % rows', v_int,
      (select count(*) from pairwise_comparisons where cycle_id = c_cycle);
  end if;

  v_tests := v_tests + 1;
  v_int := prune_pairwise_comparisons(c_cycle, 1);
  if v_int = 1
     and not exists (select 1 from pairwise_comparisons where id = v_ab)
     and exists (select 1 from pairwise_comparisons where id = v_ab2)
     and exists (select 1 from pairwise_comparisons where id = v_ac)
     and exists (select 1 from pairwise_comparisons where id = v_cd) then
    v_passed := v_passed + 1; raise notice '  [PASS] P1: prune removes only the surplus A–B, in order, never the submitted row';
  else
    raise exception '  [FAIL] P1: pruned %', v_int;
  end if;

  -- R1. From v_other: open A–B and C–D, a submitted A–D. The admin already
  -- holds A–B. Targets [admin, member]; loads before: admin 1 (its A–B),
  -- member 2 (A–C, B–C).
  delete from pairwise_comparisons where cycle_id = c_cycle;
  insert into pairwise_comparisons (cycle_id, reviewer_id, pool, application_a_id, application_b_id, assigned_at)
    values (c_cycle, v_other, 'freshman', a, b, '2026-09-02 10:00') returning id into v_o1;
  insert into pairwise_comparisons (cycle_id, reviewer_id, pool, application_a_id, application_b_id, assigned_at)
    values (c_cycle, v_other, 'freshman', c, d, '2026-09-02 11:00') returning id into v_o2;
  insert into pairwise_comparisons (cycle_id, reviewer_id, pool, application_a_id, application_b_id, winner_application_id, submitted_at, assigned_at)
    values (c_cycle, v_other, 'freshman', a, d, a, now(), '2026-09-02 09:00') returning id into v_s;
  insert into pairwise_comparisons (cycle_id, reviewer_id, pool, application_a_id, application_b_id, assigned_at)
    values (c_cycle, v_admin, 'freshman', a, b, '2026-09-02 08:00');
  insert into pairwise_comparisons (cycle_id, reviewer_id, pool, application_a_id, application_b_id, assigned_at)
    values (c_cycle, v_member, 'freshman', a, c, '2026-09-02 07:00'),
           (c_cycle, v_member, 'freshman', b, c, '2026-09-02 07:30');

  -- X1 (reassign): a member calling it directly moves nothing.
  v_tests := v_tests + 1;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_member, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_member::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    perform reassign_pairwise_reviewer(c_cycle, v_other, array[v_member]);
  exception when others then null;
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  if (select count(*) from pairwise_comparisons where reviewer_id = v_other) = 3 then
    v_passed := v_passed + 1; raise notice '  [PASS] X1: a member calling reassign directly moves nothing';
  else
    raise exception '  [FAIL] X1: member reassign moved rows';
  end if;

  -- A–B: the admin holds it, so it goes to the member (load 2 -> 3).
  -- C–D: admin load 1 (A–B) < member 3, so the admin.
  v_tests := v_tests + 1;
  v_json := reassign_pairwise_reviewer(c_cycle, v_other, array[v_admin, v_member]);
  if v_json = '{"moved": 2, "total_open": 2}'::jsonb
     and (select reviewer_id from pairwise_comparisons where id = v_o1) = v_member
     and (select reviewer_id from pairwise_comparisons where id = v_o2) = v_admin
     and (select reviewer_id from pairwise_comparisons where id = v_s) = v_other then
    v_passed := v_passed + 1; raise notice '  [PASS] R1: held pair skipped, lighter load chosen, submitted row untouched';
  else
    raise exception '  [FAIL] R1: % (o1 -> %, o2 -> %)', v_json,
      (select reviewer_id from pairwise_comparisons where id = v_o1),
      (select reviewer_id from pairwise_comparisons where id = v_o2);
  end if;

  -- R2. Tie-break by target order: equal loads go to the earlier target.
  v_tests := v_tests + 1;
  delete from pairwise_comparisons where cycle_id = c_cycle;
  insert into pairwise_comparisons (cycle_id, reviewer_id, pool, application_a_id, application_b_id, assigned_at)
    values (c_cycle, v_other, 'freshman', a, b, '2026-09-03 10:00') returning id into v_o1;
  v_json := reassign_pairwise_reviewer(c_cycle, v_other, array[v_member, v_admin]);
  if (select reviewer_id from pairwise_comparisons where id = v_o1) = v_member then
    v_passed := v_passed + 1; raise notice '  [PASS] R2: equal loads go to the earlier target';
  else
    raise exception '  [FAIL] R2: tie went to %', (select reviewer_id from pairwise_comparisons where id = v_o1);
  end if;

  raise notice '=======================================================';
  raise notice 'Pairwise tools suite complete: % / % tests PASSED', v_passed, v_tests;
  raise notice '=======================================================';
  if v_passed <> v_tests then
    raise exception 'Pairwise tools suite failed: % tests failed', v_tests - v_passed;
  end if;
end;
$$;

rollback;

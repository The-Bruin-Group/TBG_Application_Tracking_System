-- ===========================================================================
-- The Bruin Group ATS — group claim / move verification
-- File: db/tests/test_group_actions.sql
--
-- Claims and moves take the actor explicitly (migration 20260911160000). The
-- logic lives in *_core functions; *_for_actor are the Worker's service-role
-- entry points. The old auth.uid() wrappers were dropped in stage 3.
--   G1. claim_for_actor makes the actor a host and assigns them the group.
--   G2. The host must be an active staff member.
--   G3. claim_for_actor refuses a non-service caller.
--   G4. A member calling claim_pnm_group_core directly is stopped: no client
--       role has EXECUTE on it, and the core is SECURITY INVOKER besides, so
--       even a mis-grant could not assign hosts.
--   G5. move_for_actor moves the applicant and records the actor.
--   G6. Same as G4 for move_pnm_group_member_core: a member cannot move anyone.
--   G7. The auth.uid() wrappers are gone (stage 3).
--   G8. The phase window still holds.
--   N1. Swap and remove refuse outside setup/grading.
--   N2. A swap trades two applicants between two FULL groups -- net-zero, so
--       the capacity trigger never sees either group over its cap.
--   N3. A host who already submitted keeps their assignment across a swap.
--   N4. A cross-pool swap marks BOTH groups mixed.
--   N5. Swapping against an ungrouped applicant is refused (that is a move).
--   N6. An applicant cannot be swapped with themselves.
--   N7. Remove drops one applicant into the no-show pool and clears the
--       old hosts' assignments.
--   N8. The bulk clear refuses while nobody has been checked in at all.
--   N9. The bulk clear removes exactly the applicants with no attendance row.
--  N10. A member calling the new cores directly is stopped by their own rights.
--  N11. The new *_for_actor entry points refuse a non-service caller.
--   M1. A make-up group is created, labelled and seated in one call (#175).
--   M2. The bulk clear leaves a make-up nobody has checked in to alone...
--   M3. ...even after an early check-in, and clears its no-shows once it has met.
--   M4. Refused: someone already checked in, nobody chosen, no regular groups
--       yet, a locked phase, a non-service caller. Nothing is left behind.
--   M5. Refused: someone already in a group, or rejected.
--   M6. Only a group with nobody active in it can be deleted.
--   H1. A group is made by hand, before anything has been drawn.
--   H2. A move into a full group makes room, up to 12.
--   H3. Refused: already grouped, rejected, nobody or too many chosen, a locked
--       phase, a non-service caller. Nothing is left behind.
--   H4. The draw takes only who is left, numbering on from the groups there.
--   H5. The draw makes the number of groups asked for, brings an impossible count
--       into range, and mixes in a pool too small for a group of its own.
--   H6. Groups with notes are neither reshuffled nor deleted, until the notes go.
-- ===========================================================================

begin;

-- The suite's helpers live in their own schema: since stage 4a client roles
-- have no USAGE on public, and the suite calls these while acting as one.
create schema ats_test;
grant usage on schema ats_test to anon, authenticated, service_role;

create or replace function ats_test._test_as(p_role text, p_user uuid default null)
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims',
    jsonb_strip_nulls(jsonb_build_object('sub', p_user::text, 'role', p_role))::text, true);
  perform set_config('role', p_role, true);
end;
$$;

create or replace function ats_test._test_reset()
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'postgres', true);
end;
$$;

-- New functions aren't executable by client roles (stage 3b's default privileges).
grant execute on function ats_test._test_as(text, uuid), ats_test._test_reset() to public;

insert into auth.users (id, email, raw_user_meta_data) values
  ('96000000-0000-4000-8000-000000000001', 'grp.admin@bruingroup.org',    '{"first_name":"Grp","last_name":"Admin"}'),
  ('96000000-0000-4000-8000-000000000002', 'grp.member@bruingroup.org',   '{"first_name":"Grp","last_name":"Member"}'),
  ('96000000-0000-4000-8000-000000000003', 'grp.member2@bruingroup.org',  '{"first_name":"Grp","last_name":"Two"}'),
  ('96000000-0000-4000-8000-000000000004', 'grp.inactive@bruingroup.org', '{"first_name":"Grp","last_name":"Inactive"}'),
  ('96000000-0000-4000-8000-000000000005', 'grp.applicant@uclabruin.test','{"first_name":"Grp","last_name":"Applicant"}');

-- Staff roles are granted by promotion after signup (no allowlist).
update public.users set role = 'admin' where email = 'grp.admin@bruingroup.org';
update public.users set role = 'member' where email = 'grp.member@bruingroup.org';
update public.users set role = 'member' where email = 'grp.member2@bruingroup.org';
update public.users set role = 'member' where email = 'grp.inactive@bruingroup.org';

-- Fixture writes that the protection triggers reserve for admins (stage,
-- is_active) go through as the service role, the way the Worker writes them.
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

update users set is_active = false where id = '96000000-0000-4000-8000-000000000004';

insert into cycles (id, name, season, year, current_stage, current_phase,
                    applications_open_at, applications_close_at)
values ('96000000-0000-4000-8000-0000000000c1', 'Group Test Cycle', 'winter', 2034,
        'coffee_chat', 'setup', now() - interval '9 days', now() - interval '2 days');

insert into applications (id, cycle_id, first_name, last_name, email, grad_year, standing,
                          cohort, pool, majors, gpa, gpa_type, stage, status)
values
  ('96000000-0000-4000-8000-0000000000a1', '96000000-0000-4000-8000-0000000000c1', 'Ann', 'One', 'ann@x.test',
   2037, 'freshman', 'freshman', 'freshman', 'Econ', 3.6, 'high_school', 'coffee_chat', 'in_progress'),
  ('96000000-0000-4000-8000-0000000000a2', '96000000-0000-4000-8000-0000000000c1', 'Bo', 'Two', 'bo@x.test',
   2037, 'freshman', 'freshman', 'freshman', 'Econ', 3.6, 'high_school', 'coffee_chat', 'in_progress');

insert into pnm_groups (id, cycle_id, stage, label, pool, capacity) values
  ('96000000-0000-4000-8000-0000000000e1', '96000000-0000-4000-8000-0000000000c1', 'coffee_chat', 'Group 1', 'freshman', 5),
  ('96000000-0000-4000-8000-0000000000e2', '96000000-0000-4000-8000-0000000000c1', 'coffee_chat', 'Group 2', 'freshman', 5);

insert into pnm_group_members (group_id, stage, application_id) values
  ('96000000-0000-4000-8000-0000000000e1', 'coffee_chat', '96000000-0000-4000-8000-0000000000a1'),
  ('96000000-0000-4000-8000-0000000000e1', 'coffee_chat', '96000000-0000-4000-8000-0000000000a2');

-- Fixture for the no-show pool and swap cases. Its own applicants and groups,
-- because G1-G8 mutate the ones above. Groups 3-5 are drawn at capacity 2 and
-- filled, so a swap into them is only possible because it is net-zero.
-- Pool is derived from standing by sync_application_cohort_pool, so 'sophomore'
-- is how Group 5 becomes a sophomore_plus group.
insert into applications (id, cycle_id, first_name, last_name, email, grad_year, standing,
                          cohort, pool, majors, gpa, gpa_type, stage, status)
values
  ('96000000-0000-4000-8000-0000000000a3', '96000000-0000-4000-8000-0000000000c1', 'Cy', 'Three', 'cy@x.test',
   2037, 'freshman', 'freshman', 'freshman', 'Econ', 3.6, 'high_school', 'coffee_chat', 'in_progress'),
  ('96000000-0000-4000-8000-0000000000a4', '96000000-0000-4000-8000-0000000000c1', 'Di', 'Four', 'di@x.test',
   2037, 'freshman', 'freshman', 'freshman', 'Econ', 3.6, 'high_school', 'coffee_chat', 'in_progress'),
  ('96000000-0000-4000-8000-0000000000a5', '96000000-0000-4000-8000-0000000000c1', 'Ed', 'Five', 'ed@x.test',
   2036, 'sophomore', 'sophomore', 'sophomore_plus', 'Econ', 3.6, 'college', 'coffee_chat', 'in_progress'),
  ('96000000-0000-4000-8000-0000000000a6', '96000000-0000-4000-8000-0000000000c1', 'Fay', 'Six', 'fay@x.test',
   2037, 'freshman', 'freshman', 'freshman', 'Econ', 3.6, 'high_school', 'coffee_chat', 'in_progress'),
  ('96000000-0000-4000-8000-0000000000a7', '96000000-0000-4000-8000-0000000000c1', 'Gus', 'Seven', 'gus@x.test',
   2037, 'freshman', 'freshman', 'freshman', 'Econ', 3.6, 'high_school', 'coffee_chat', 'in_progress'),
  ('96000000-0000-4000-8000-0000000000a8', '96000000-0000-4000-8000-0000000000c1', 'Hal', 'Eight', 'hal@x.test',
   2036, 'sophomore', 'sophomore', 'sophomore_plus', 'Econ', 3.6, 'college', 'coffee_chat', 'in_progress'),
  ('96000000-0000-4000-8000-0000000000a9', '96000000-0000-4000-8000-0000000000c1', 'Ivy', 'Nine', 'ivy@x.test',
   2037, 'freshman', 'freshman', 'freshman', 'Econ', 3.6, 'high_school', 'coffee_chat', 'in_progress');

insert into pnm_groups (id, cycle_id, stage, label, pool, capacity) values
  ('96000000-0000-4000-8000-0000000000e3', '96000000-0000-4000-8000-0000000000c1', 'coffee_chat', 'Group 3', 'freshman', 2),
  ('96000000-0000-4000-8000-0000000000e4', '96000000-0000-4000-8000-0000000000c1', 'coffee_chat', 'Group 4', 'freshman', 2),
  ('96000000-0000-4000-8000-0000000000e5', '96000000-0000-4000-8000-0000000000c1', 'coffee_chat', 'Group 5', 'sophomore_plus', 2);

insert into pnm_group_members (group_id, stage, application_id) values
  ('96000000-0000-4000-8000-0000000000e3', 'coffee_chat', '96000000-0000-4000-8000-0000000000a3'),
  ('96000000-0000-4000-8000-0000000000e3', 'coffee_chat', '96000000-0000-4000-8000-0000000000a4'),
  ('96000000-0000-4000-8000-0000000000e4', 'coffee_chat', '96000000-0000-4000-8000-0000000000a6'),
  ('96000000-0000-4000-8000-0000000000e4', 'coffee_chat', '96000000-0000-4000-8000-0000000000a7'),
  ('96000000-0000-4000-8000-0000000000e5', 'coffee_chat', '96000000-0000-4000-8000-0000000000a5'),
  ('96000000-0000-4000-8000-0000000000e5', 'coffee_chat', '96000000-0000-4000-8000-0000000000a8');

select ats_test._test_reset();

do $$
declare
  v_admin    uuid := '96000000-0000-4000-8000-000000000001';
  v_member   uuid := '96000000-0000-4000-8000-000000000002';
  v_member2  uuid := '96000000-0000-4000-8000-000000000003';
  v_inactive uuid := '96000000-0000-4000-8000-000000000004';
  v_applicnt uuid := '96000000-0000-4000-8000-000000000005';
  v_g1       uuid := '96000000-0000-4000-8000-0000000000e1';
  v_g2       uuid := '96000000-0000-4000-8000-0000000000e2';
  v_a1       uuid := '96000000-0000-4000-8000-0000000000a1';
  v_e3       uuid := '96000000-0000-4000-8000-0000000000e3';
  v_e4       uuid := '96000000-0000-4000-8000-0000000000e4';
  v_e5       uuid := '96000000-0000-4000-8000-0000000000e5';
  v_a3       uuid := '96000000-0000-4000-8000-0000000000a3';
  v_a4       uuid := '96000000-0000-4000-8000-0000000000a4';
  v_a5       uuid := '96000000-0000-4000-8000-0000000000a5';
  v_a6       uuid := '96000000-0000-4000-8000-0000000000a6';
  v_a7       uuid := '96000000-0000-4000-8000-0000000000a7';
  v_a8       uuid := '96000000-0000-4000-8000-0000000000a8';
  v_a9       uuid := '96000000-0000-4000-8000-0000000000a9';
  v_cycle    uuid := '96000000-0000-4000-8000-0000000000c1';
  v_n        integer;
  v_mk       uuid;
  v_hand     uuid;
  h          uuid[];
  v_states   text[] := '{}';
  v_state2   text;
  v_result   jsonb;
  v_state    text;
  v_tests    int := 0;
  v_passed   int := 0;
begin
  raise notice '=======================================================';
  raise notice 'Group actions suite';
  raise notice '=======================================================';

  -- G1
  v_tests := v_tests + 1;
  perform ats_test._test_as('service_role');
  v_result := public.claim_pnm_group_for_actor(v_g1, v_member);
  perform ats_test._test_reset();
  if exists (select 1 from pnm_group_hosts where group_id = v_g1 and member_id = v_member)
     and (select count(*) from review_assignments where reviewer_id = v_member and stage = 'coffee_chat') = 2
     and (v_result ->> 'assignments_created')::int = 2 then
    v_passed := v_passed + 1; raise notice '  [PASS] G1: claim_for_actor hosts the actor and assigns both applicants';
  else
    raise exception '  [FAIL] G1: %', v_result;
  end if;

  -- G2
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('service_role');
  begin perform public.claim_pnm_group_for_actor(v_g1, v_applicnt); exception when others then v_state := sqlstate; end;
  if v_state = 'P0001' then
    v_state := null;
    begin perform public.claim_pnm_group_for_actor(v_g1, v_inactive); exception when others then v_state := sqlstate; end;
  end if;
  perform ats_test._test_reset();
  if v_state = 'P0001' and not exists (select 1 from pnm_group_hosts where member_id in (v_applicnt, v_inactive)) then
    v_passed := v_passed + 1; raise notice '  [PASS] G2: an applicant or inactive member cannot be made a host';
  else
    raise exception '  [FAIL] G2: sqlstate=%', v_state;
  end if;

  -- G3
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('authenticated', v_member2);
  begin perform public.claim_pnm_group_for_actor(v_g2, v_member2); exception when others then v_state := sqlstate; end;
  perform ats_test._test_reset();
  if v_state = '42501' then
    v_passed := v_passed + 1; raise notice '  [PASS] G3: claim_for_actor refuses a non-service caller';
  else
    raise exception '  [FAIL] G3: sqlstate=%', v_state;
  end if;

  -- G4
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('authenticated', v_member2);
  begin perform public.claim_pnm_group_core(v_g2, v_member2); exception when others then v_state := sqlstate; end;
  perform ats_test._test_reset();
  if v_state is not null and not exists (select 1 from pnm_group_hosts where member_id = v_member2) then
    v_passed := v_passed + 1; raise notice '  [PASS] G4: a member calling claim core directly is stopped by their own rights (%)', v_state;
  else
    raise exception '  [FAIL] G4: direct core call succeeded';
  end if;

  -- G5
  v_tests := v_tests + 1;
  perform ats_test._test_as('service_role');
  v_result := public.move_pnm_group_member_for_actor(v_a1, v_g2, v_admin);
  perform ats_test._test_reset();
  if (v_result ->> 'moved')::boolean
     and exists (select 1 from pnm_group_members where application_id = v_a1 and group_id = v_g2)
     and exists (select 1 from application_events where application_id = v_a1 and actor_id = v_admin and note like 'Moved from Group 1 to Group 2%') then
    v_passed := v_passed + 1; raise notice '  [PASS] G5: move_for_actor moves the applicant and records the actor';
  else
    raise exception '  [FAIL] G5: %', v_result;
  end if;

  -- G6
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('authenticated', v_member);
  begin perform public.move_pnm_group_member_core(v_a1, v_g1, v_member); exception when others then v_state := sqlstate; end;
  perform ats_test._test_reset();
  if v_state is not null and exists (select 1 from pnm_group_members where application_id = v_a1 and group_id = v_g2) then
    v_passed := v_passed + 1; raise notice '  [PASS] G6: a member calling move core directly is stopped by their own rights (%)', v_state;
  else
    raise exception '  [FAIL] G6: direct core call moved the applicant';
  end if;

  -- G7
  v_tests := v_tests + 1;
  if to_regprocedure('claim_pnm_group_reviews(uuid)') is null
     and to_regprocedure('move_pnm_group_member(uuid, uuid)') is null then
    v_passed := v_passed + 1; raise notice '  [PASS] G7: the auth.uid() wrappers are gone';
  else
    raise exception '  [FAIL] G7: an auth.uid() group wrapper still exists';
  end if;

  -- G8
  v_tests := v_tests + 1; v_state := null;
  update cycles set current_phase = 'closed' where id = '96000000-0000-4000-8000-0000000000c1';
  perform ats_test._test_as('service_role');
  begin perform public.claim_pnm_group_for_actor(v_g1, v_member2); exception when others then v_state := sqlstate; end;
  perform ats_test._test_reset();
  if v_state = 'P0001' then
    v_passed := v_passed + 1; raise notice '  [PASS] G8: claims outside setup/grading are refused';
  else
    raise exception '  [FAIL] G8: sqlstate=%', v_state;
  end if;

  -- N1. G8 left the cycle 'closed', so the new operations are refused too.
  v_tests := v_tests + 1; v_state := null; v_state2 := null;
  perform ats_test._test_as('service_role');
  begin perform public.swap_pnm_group_members_for_actor(v_a3, v_a6, 'coffee_chat', v_admin);
  exception when others then v_state := sqlstate; end;
  begin perform public.remove_pnm_group_member_for_actor(v_a3, 'coffee_chat', v_admin);
  exception when others then v_state2 := sqlstate; end;
  perform ats_test._test_reset();
  if v_state = 'P0001' and v_state2 = 'P0001'
     and exists (select 1 from pnm_group_members where application_id = v_a3 and group_id = v_e3) then
    v_passed := v_passed + 1; raise notice '  [PASS] N1: swap and remove are refused outside setup/grading';
  else
    raise exception '  [FAIL] N1: swap=% remove=%', v_state, v_state2;
  end if;

  -- Back into the round for the rest, and give Group 3 a host who has already
  -- submitted on Cy — the assignment that must survive a swap.
  update cycles set current_phase = 'grading' where id = v_cycle;
  perform ats_test._test_as('service_role');
  perform public.claim_pnm_group_for_actor(v_e3, v_member2);
  perform ats_test._test_reset();
  insert into reviews (application_id, reviewer_id, stage, scores, submitted_at)
  values (v_a3, v_member2, 'coffee_chat', '{}'::jsonb, now());

  -- N2. Both groups are at capacity 2, and a swap leaves them there.
  v_tests := v_tests + 1;
  perform ats_test._test_as('service_role');
  v_result := public.swap_pnm_group_members_for_actor(v_a3, v_a6, 'coffee_chat', v_admin);
  perform ats_test._test_reset();
  if (v_result ->> 'swapped')::boolean
     and exists (select 1 from pnm_group_members where application_id = v_a3 and group_id = v_e4)
     and exists (select 1 from pnm_group_members where application_id = v_a6 and group_id = v_e3)
     and (select count(*) from pnm_group_members where group_id = v_e3) = 2
     and (select count(*) from pnm_group_members where group_id = v_e4) = 2
     and exists (select 1 from application_events
                  where application_id = v_a3 and actor_id = v_admin
                    and note like 'Swapped from Group 3 to Group 4%') then
    v_passed := v_passed + 1; raise notice '  [PASS] N2: a swap trades two applicants between two FULL groups';
  else
    raise exception '  [FAIL] N2: %', v_result;
  end if;

  -- N3. Cy left Group 3, whose host already graded them: that assignment stays.
  v_tests := v_tests + 1;
  -- N7 covers the other side: an assignment with NO submitted review is cleared.
  if exists (select 1 from review_assignments
              where application_id = v_a3 and reviewer_id = v_member2 and stage = 'coffee_chat') then
    v_passed := v_passed + 1; raise notice '  [PASS] N3: a submitted grade keeps its assignment across a swap';
  else
    raise exception '  [FAIL] N3: the submitted host assignment was dropped';
  end if;

  -- N4. Group 3 is freshman, Group 5 sophomore_plus: trading one each way
  -- leaves both holding both pools.
  v_tests := v_tests + 1;
  perform ats_test._test_as('service_role');
  v_result := public.swap_pnm_group_members_for_actor(v_a4, v_a5, 'coffee_chat', v_admin);
  perform ats_test._test_reset();
  if (v_result ->> 'swapped')::boolean
     and (select pool from pnm_groups where id = v_e3) = 'mixed'
     and (select pool from pnm_groups where id = v_e5) = 'mixed' then
    v_passed := v_passed + 1; raise notice '  [PASS] N4: a cross-pool swap marks both groups mixed';
  else
    raise exception '  [FAIL] N4: e3=% e5=% %',
      (select pool from pnm_groups where id = v_e3), (select pool from pnm_groups where id = v_e5), v_result;
  end if;

  -- N5 / N6. The two shapes that are not a swap.
  v_tests := v_tests + 1; v_state := null; v_state2 := null;
  perform ats_test._test_as('service_role');
  begin perform public.swap_pnm_group_members_for_actor(v_a3, v_a9, 'coffee_chat', v_admin);
  exception when others then v_state := sqlstate; end;
  begin perform public.swap_pnm_group_members_for_actor(v_a3, v_a3, 'coffee_chat', v_admin);
  exception when others then v_state2 := sqlstate; end;
  perform ats_test._test_reset();
  if v_state = 'P0001' and v_state2 = 'P0001'
     and not exists (select 1 from pnm_group_members where application_id = v_a9) then
    v_passed := v_passed + 1; raise notice '  [PASS] N5/N6: swapping an ungrouped applicant, or one with themselves, is refused';
  else
    raise exception '  [FAIL] N5/N6: ungrouped=% self=%', v_state, v_state2;
  end if;

  -- N7. Remove: out of the group, out of its hosts' queues, still in the round.
  v_tests := v_tests + 1;
  perform ats_test._test_as('service_role');
  v_result := public.remove_pnm_group_member_for_actor(v_a6, 'coffee_chat', v_admin);
  perform ats_test._test_reset();
  if (v_result ->> 'removed')::boolean
     and (v_result ->> 'from_group_id')::uuid = v_e3
     and not exists (select 1 from pnm_group_members where application_id = v_a6)
     and not exists (select 1 from review_assignments
                      where application_id = v_a6 and reviewer_id = v_member2 and stage = 'coffee_chat')
     and exists (select 1 from application_events
                  where application_id = v_a6 and note like 'Removed from Group 3%not checked in') then
    v_passed := v_passed + 1; raise notice '  [PASS] N7: remove drops one applicant into the no-show pool';
  else
    raise exception '  [FAIL] N7: %', v_result;
  end if;

  -- N8. Nobody is checked in yet: the sweep would empty every group, so it stops.
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('service_role');
  begin perform public.clear_not_checked_in_pnm_members_for_actor(v_cycle, 'coffee_chat', v_admin);
  exception when others then v_state := sqlstate; end;
  perform ats_test._test_reset();
  if v_state = 'P0001'
     and (select count(*) from pnm_group_members m join pnm_groups g on g.id = m.group_id
           where g.cycle_id = v_cycle and g.stage = 'coffee_chat') > 0 then
    v_passed := v_passed + 1; raise notice '  [PASS] N8: the bulk clear refuses while nobody has been checked in';
  else
    raise exception '  [FAIL] N8: sqlstate=%', v_state;
  end if;

  -- N9. Check two in; everyone else in a group for this round goes.
  insert into round_attendance (cycle_id, application_id, stage, checked_in_by)
  values (v_cycle, v_a3, 'coffee_chat', v_admin),
         (v_cycle, v_a5, 'coffee_chat', v_admin);

  v_tests := v_tests + 1;
  perform ats_test._test_as('service_role');
  v_result := public.clear_not_checked_in_pnm_members_for_actor(v_cycle, 'coffee_chat', v_admin);
  perform ats_test._test_reset();
  select count(*) into v_n
    from pnm_group_members m join pnm_groups g on g.id = m.group_id
   where g.cycle_id = v_cycle and g.stage = 'coffee_chat';
  if (v_result ->> 'removed')::int > 0
     and v_n = 2
     and not exists (
       select 1 from pnm_group_members m join pnm_groups g on g.id = m.group_id
        where g.cycle_id = v_cycle and g.stage = 'coffee_chat'
          and not exists (select 1 from round_attendance ra
                           where ra.application_id = m.application_id and ra.stage = 'coffee_chat')) then
    v_passed := v_passed + 1; raise notice '  [PASS] N9: the bulk clear removes exactly the no-shows (% left)', v_n;
  else
    raise exception '  [FAIL] N9: % left=%', v_result, v_n;
  end if;

  -- N10. The cores are SECURITY INVOKER and revoked from every role.
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('authenticated', v_member);
  begin perform public.swap_pnm_group_members_core(v_a3, v_a5, 'coffee_chat', v_member);
  exception when others then v_state := sqlstate; end;
  perform ats_test._test_reset();
  if v_state is not null
     and exists (select 1 from pnm_group_members where application_id = v_a3 and group_id = v_e4) then
    v_passed := v_passed + 1; raise notice '  [PASS] N10: a member calling the swap core directly is stopped (%)', v_state;
  else
    raise exception '  [FAIL] N10: direct core call went through';
  end if;

  -- N11. And the entry points check the caller is the service role.
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('authenticated', v_member2);
  begin perform public.remove_pnm_group_member_for_actor(v_a3, 'coffee_chat', v_member2);
  exception when others then v_state := sqlstate; end;
  perform ats_test._test_reset();
  if v_state = '42501' then
    v_passed := v_passed + 1; raise notice '  [PASS] N11: the new entry points refuse a non-service caller';
  else
    raise exception '  [FAIL] N11: sqlstate=%', v_state;
  end if;

  -- M1. Two no-shows get a make-up group; the second make-up takes the next number.
  v_tests := v_tests + 1;
  perform ats_test._test_as('service_role');
  v_result := public.create_makeup_pnm_group_for_actor(
    v_cycle, 'coffee_chat', array[v_a4, v_a8, v_a4], now() + interval '1 day', '  Kerckhoff  ', v_admin);
  v_mk := (v_result ->> 'group_id')::uuid;
  v_result := public.create_makeup_pnm_group_for_actor(
    v_cycle, 'coffee_chat', array[v_a7], null, '', v_admin);
  perform ats_test._test_reset();
  if (select (label, is_makeup, location, pool, capacity)::text from pnm_groups where id = v_mk)
       = '("Coffee Chat Make-up 1",t,Kerckhoff,mixed,5)'
     and (select count(*) from pnm_group_members where group_id = v_mk) = 2
     and v_result ->> 'label' = 'Coffee Chat Make-up 2'
     and exists (select 1 from application_events
                  where application_id = v_a4 and actor_id = v_admin
                    and note = 'Placed in Coffee Chat Make-up 1 (coffee_chat)') then
    v_passed := v_passed + 1; raise notice '  [PASS] M1: a make-up group is created and seated';
  else
    raise exception '  [FAIL] M1: %', (select g::text from pnm_groups g where id = v_mk);
  end if;

  -- M2. Nobody has checked in to either make-up, so the sweep passes them by.
  v_tests := v_tests + 1;
  perform ats_test._test_as('service_role');
  v_result := public.clear_not_checked_in_pnm_members_for_actor(v_cycle, 'coffee_chat', v_admin);
  perform ats_test._test_reset();
  select count(*) into v_n from pnm_group_members m join pnm_groups g on g.id = m.group_id
   where g.cycle_id = v_cycle and g.is_makeup;
  if (v_result ->> 'removed')::int = 0 and v_n = 3 then
    v_passed := v_passed + 1; raise notice '  [PASS] M2: the bulk clear leaves an upcoming make-up alone';
  else
    raise exception '  [FAIL] M2: % left=%', v_result, v_n;
  end if;

  -- M3. One of the two checks in a day before the make-up: it still hasn't met.
  -- Once its time comes the same check-in counts, and the other is a no-show.
  -- Make-up 2 has no time set, so it still waits.
  v_tests := v_tests + 1;
  insert into round_attendance (cycle_id, application_id, stage, checked_in_by)
  values (v_cycle, v_a4, 'coffee_chat', v_admin);
  perform ats_test._test_as('service_role');
  v_result := public.clear_not_checked_in_pnm_members_for_actor(v_cycle, 'coffee_chat', v_admin);
  perform ats_test._test_reset();
  if (v_result ->> 'removed')::int <> 0 then
    raise exception '  [FAIL] M3: an early check-in cleared the make-up: %', v_result;
  end if;
  update pnm_groups set scheduled_at = now() + interval '30 minutes' where id = v_mk;
  perform ats_test._test_as('service_role');
  v_result := public.clear_not_checked_in_pnm_members_for_actor(v_cycle, 'coffee_chat', v_admin);
  perform ats_test._test_reset();
  if v_result -> 'application_ids' = to_jsonb(array[v_a8])
     and exists (select 1 from pnm_group_members where application_id = v_a7) then
    v_passed := v_passed + 1; raise notice '  [PASS] M3: a make-up is cleared only once it has met';
  else
    raise exception '  [FAIL] M3: %', v_result;
  end if;

  -- M4. Each refusal, and no group left behind by any of them.
  v_tests := v_tests + 1; v_states := '{}';
  select count(*) into v_n from pnm_groups where cycle_id = v_cycle;
  perform ats_test._test_as('service_role');
  begin perform public.create_makeup_pnm_group_for_actor(v_cycle, 'coffee_chat', array[v_a8, v_a4], null, null, v_admin);
  exception when others then v_states := v_states || sqlerrm; end;
  begin perform public.create_makeup_pnm_group_for_actor(v_cycle, 'coffee_chat', '{}', null, null, v_admin);
  exception when others then v_states := v_states || sqlerrm; end;
  begin perform public.create_makeup_pnm_group_for_actor(v_cycle, 'group_showcase', array[v_a8], null, null, v_admin);
  exception when others then v_states := v_states || sqlerrm; end;
  perform ats_test._test_as('authenticated', v_member2);
  begin perform public.create_makeup_pnm_group_for_actor(v_cycle, 'coffee_chat', array[v_a8], null, null, v_member2);
  exception when others then v_states := v_states || sqlstate; end;
  perform ats_test._test_reset();
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  update cycles set current_phase = 'deliberation' where id = v_cycle;
  begin perform public.create_makeup_pnm_group_for_actor(v_cycle, 'coffee_chat', array[v_a8], null, null, v_admin);
  exception when others then v_states := v_states || sqlerrm; end;
  if v_states = array[
       'someone selected has already checked in for this round',
       'a make-up group needs between 1 and 12 applicants',
       'generate this round''s groups before adding a make-up group',
       '42501',
       'make-up groups can only be added during the setup or grading phases']
     and (select count(*) from pnm_groups where cycle_id = v_cycle) = v_n then
    v_passed := v_passed + 1; raise notice '  [PASS] M4: ineligible make-ups are refused whole';
  else
    raise exception '  [FAIL] M4: %', v_states;
  end if;

  -- M5. Nobody is taken out of a group they are already in, or added once rejected.
  v_tests := v_tests + 1; v_states := '{}';
  update cycles set current_phase = 'grading' where id = v_cycle;
  select count(*) into v_n from pnm_groups where cycle_id = v_cycle;
  select group_id into v_mk from pnm_group_members where application_id = v_a7;
  perform ats_test._test_as('service_role');
  begin perform public.create_makeup_pnm_group_for_actor(v_cycle, 'coffee_chat', array[v_a8, v_a7], null, null, v_admin);
  exception when others then v_states := v_states || sqlerrm; end;
  perform ats_test._test_reset();
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  update applications set status = 'rejected' where id = v_a8;
  begin perform public.create_makeup_pnm_group_for_actor(v_cycle, 'coffee_chat', array[v_a8], null, null, v_admin);
  exception when others then v_states := v_states || sqlerrm; end;
  if v_states = array[
       'someone selected is already in a group for this round',
       'rejected applicants cannot be put in a make-up group']
     and (select group_id from pnm_group_members where application_id = v_a7) = v_mk
     and (select count(*) from pnm_groups where cycle_id = v_cycle) = v_n then
    v_passed := v_passed + 1; raise notice '  [PASS] M5: a make-up never takes someone from another group';
  else
    raise exception '  [FAIL] M5: %', v_states;
  end if;

  -- M6. A group is deleted only with nobody active in it. A withdrawn member
  -- doesn't block it, and their host's assignment goes with them.
  v_tests := v_tests + 1; v_state := null; v_state2 := null;
  perform ats_test._test_as('service_role');
  perform public.claim_pnm_group_for_actor(v_mk, v_member2);
  begin perform public.delete_pnm_group_for_actor(v_mk, v_admin);
  exception when others then v_state := sqlerrm; end;
  perform ats_test._test_as('authenticated', v_member2);
  begin perform public.delete_pnm_group_for_actor(v_mk, v_member2);
  exception when others then v_state2 := sqlstate; end;
  perform ats_test._test_reset();
  if v_state is distinct from 'move everyone out of this group before deleting it'
     or v_state2 is distinct from '42501'
     or not exists (select 1 from review_assignments where application_id = v_a7 and reviewer_id = v_member2) then
    raise exception '  [FAIL] M6: % %', v_state, v_state2;
  end if;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  update applications set status = 'withdrawn' where id = v_a7;
  -- Called before the checks: one expression would read them from a snapshot
  -- taken before the delete.
  v_result := jsonb_build_array(public.delete_pnm_group_for_actor(v_mk, v_admin));
  v_result := v_result || to_jsonb(public.delete_pnm_group_for_actor(v_mk, v_admin));
  v_result := v_result || to_jsonb(public.delete_pnm_group_for_actor(v_g1, v_admin));
  if v_result = '[true, false, true]'
     and not exists (select 1 from pnm_groups where id in (v_mk, v_g1))
     and not exists (select 1 from pnm_group_members where application_id = v_a7)
     and not exists (select 1 from review_assignments where application_id = v_a7 and reviewer_id = v_member2)
     and exists (select 1 from application_events where application_id = v_a7 and actor_id = v_admin
                  and note like '%group deleted') then
    v_passed := v_passed + 1; raise notice '  [PASS] M6: only a group with nobody active in it is deleted';
  else
    raise exception '  [FAIL] M6: % or something was left behind', v_result;
  end if;

  -- The hand-made cases run in Group Showcase, where nothing has been drawn:
  -- h[1..13] freshmen, h[14..16] sophomores.
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  with made as (
    insert into applications (cycle_id, first_name, last_name, email, grad_year, standing,
                              cohort, pool, majors, gpa, gpa_type, stage, status)
    select v_cycle, 'Hand', lpad(i::text, 2, '0'), 'hand' || i || '@x.test',
           case when i <= 13 then 2037 else 2036 end,
           (case when i <= 13 then 'freshman' else 'sophomore' end)::standing,
           (case when i <= 13 then 'freshman' else 'sophomore' end)::grade_cohort,
           (case when i <= 13 then 'freshman' else 'sophomore_plus' end)::applicant_pool,
           'Econ', 3.6, 'college', 'group_showcase', 'in_progress'
    from generate_series(1, 16) i
    returning id, last_name
  )
  select array_agg(id order by last_name) into h from made;

  -- H1. Five of them, one a sophomore.
  v_tests := v_tests + 1;
  perform ats_test._test_as('service_role');
  v_result := public.create_pnm_group_for_actor(
    v_cycle, 'group_showcase', h[1:4] || h[14], v_admin);
  perform ats_test._test_reset();
  v_hand := (v_result ->> 'group_id')::uuid;
  if (select (label, is_makeup, pool, capacity)::text from pnm_groups where id = v_hand)
       = '("Group Showcase Group 1",f,mixed,5)'
     and (select count(*) from pnm_group_members where group_id = v_hand) = 5
     and exists (select 1 from application_events where application_id = h[1] and actor_id = v_admin
                  and note = 'Placed in Group Showcase Group 1 (group_showcase)') then
    v_passed := v_passed + 1; raise notice '  [PASS] H1: a group is made by hand';
  else
    raise exception '  [FAIL] H1: % %', v_result, (select g::text from pnm_groups g where id = v_hand);
  end if;

  -- H2. It holds five of five. Seven more fit; the thirteenth person does not.
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('service_role');
  for v_n in 5..11 loop
    perform public.move_pnm_group_member_for_actor(h[v_n], v_hand, v_admin);
  end loop;
  begin perform public.move_pnm_group_member_for_actor(h[12], v_hand, v_admin);
  exception when others then v_state := sqlerrm; end;
  perform ats_test._test_reset();
  if v_state = 'Group Showcase Group 1 is full (12 applicants)'
     and (select capacity from pnm_groups where id = v_hand) = 12
     and (select count(*) from pnm_group_members where group_id = v_hand) = 12 then
    v_passed := v_passed + 1; raise notice '  [PASS] H2: a full group makes room, up to 12';
  else
    raise exception '  [FAIL] H2: %', v_state;
  end if;

  -- H3. h[16] is rejected.
  v_tests := v_tests + 1; v_states := '{}';
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  update applications set status = 'rejected' where id = h[16];
  perform ats_test._test_as('service_role');
  begin perform public.create_pnm_group_for_actor(v_cycle, 'group_showcase', array[h[12], h[1]], v_admin);
  exception when others then v_states := v_states || sqlerrm; end;
  begin perform public.create_pnm_group_for_actor(v_cycle, 'group_showcase', array[h[12], h[16]], v_admin);
  exception when others then v_states := v_states || sqlerrm; end;
  begin perform public.create_pnm_group_for_actor(v_cycle, 'group_showcase', '{}', v_admin);
  exception when others then v_states := v_states || sqlerrm; end;
  begin perform public.create_pnm_group_for_actor(v_cycle, 'group_showcase', h[1:13], v_admin);
  exception when others then v_states := v_states || sqlerrm; end;
  perform ats_test._test_as('authenticated', v_member2);
  begin perform public.create_pnm_group_for_actor(v_cycle, 'group_showcase', array[h[12]], v_member2);
  exception when others then v_states := v_states || sqlstate; end;
  perform ats_test._test_reset();
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  update cycles set current_phase = 'deliberation' where id = v_cycle;
  begin perform public.create_pnm_group_for_actor(v_cycle, 'group_showcase', array[h[12]], v_admin);
  exception when others then v_states := v_states || sqlerrm; end;
  if v_states = array[
       'someone selected is already in a group for this round',
       'rejected applicants cannot be grouped',
       'a group needs between 1 and 12 applicants',
       'a group needs between 1 and 12 applicants',
       '42501',
       'groups can only be added during the setup or grading phases']
     and (select count(*) from pnm_groups where cycle_id = v_cycle and stage = 'group_showcase') = 1
     and not exists (select 1 from pnm_group_members where application_id = h[12]) then
    v_passed := v_passed + 1; raise notice '  [PASS] H3: ineligible groups are refused whole';
  else
    raise exception '  [FAIL] H3: %', v_states;
  end if;

  -- H4. Left over: two freshmen and one sophomore, too few for two groups, plus
  -- the rejected one.
  v_tests := v_tests + 1; v_state := null;
  update cycles set current_phase = 'setup' where id = v_cycle;
  perform ats_test._test_as('service_role');
  v_result := public.draw_pnm_groups(v_cycle, 'group_showcase', 2);
  begin perform public.draw_pnm_groups(v_cycle, 'group_showcase', 2);
  exception when others then v_state := sqlerrm; end;
  perform ats_test._test_reset();
  if v_result = '{"groups_created": 1, "applicants_assigned": 3}'
     and v_state = 'everyone in this round is already in a group'
     and (select count(*) from pnm_group_members where group_id = v_hand) = 12
     and (select array_agg(label || ' ' || pool order by label) from pnm_groups
           where cycle_id = v_cycle and stage = 'group_showcase' and id <> v_hand)
         = array['Group Showcase Group 2 mixed']
     and not exists (select 1 from pnm_group_members where application_id = h[16]) then
    v_passed := v_passed + 1; raise notice '  [PASS] H4: the draw takes only who is left';
  else
    raise exception '  [FAIL] H4: % %', v_result, v_state;
  end if;

  -- H5. Thirteen freshmen and two sophomores, drawn afresh with each count. Two
  -- are too few for a group, so they are mixed into one, together. The fewest is
  -- 2 (fifteen don't fit in one group) and the most is 7 (pairs).
  v_tests := v_tests + 1; v_states := '{}';
  foreach v_n in array array[4, 1, 99, null] loop
    perform ats_test._test_as('service_role');
    perform public.reset_pnm_groups(v_cycle, 'group_showcase');
    perform public.draw_pnm_groups(v_cycle, 'group_showcase', v_n);
    perform ats_test._test_reset();
    v_states := v_states || (
      select string_agg(left(pool::text, 1) || n, ' ' order by pool::text, n desc)
      from (select g.pool, count(*) n from pnm_groups g join pnm_group_members m on m.group_id = g.id
             where g.cycle_id = v_cycle and g.stage = 'group_showcase' group by g.id) sizes);
  end loop;
  if v_states = array['f4 f4 f3 m4', 'f7 m8', 'f2 f2 f2 f2 f2 f2 m3', 'f5 f5 m5'] then
    v_passed := v_passed + 1; raise notice '  [PASS] H5: the draw makes the number of groups asked for';
  else
    raise exception '  [FAIL] H5: %', v_states;
  end if;

  -- H6. A note on one group, emptied of people so only the note is in the way.
  v_tests := v_tests + 1; v_states := '{}';
  select id into v_hand from pnm_groups where cycle_id = v_cycle and stage = 'group_showcase' limit 1;
  delete from pnm_group_members where group_id = v_hand;
  insert into pnm_group_notes (group_id, author_id, notes) values (v_hand, v_admin, 'Never agreed');
  perform ats_test._test_as('service_role');
  begin perform public.reset_pnm_groups(v_cycle, 'group_showcase');
  exception when others then v_states := v_states || sqlerrm; end;
  begin perform public.delete_pnm_group_for_actor(v_hand, v_admin);
  exception when others then v_states := v_states || sqlerrm; end;
  perform ats_test._test_reset();
  v_n := (select count(*) from pnm_group_notes where group_id = v_hand);
  perform ats_test._test_as('service_role');
  perform public.delete_pnm_group_for_actor(v_hand, v_admin, true);
  perform ats_test._test_reset();
  insert into pnm_group_notes (group_id, author_id, notes)
    select id, v_admin, 'Quiet' from pnm_groups where cycle_id = v_cycle and stage = 'group_showcase' limit 1;
  perform ats_test._test_as('service_role');
  perform public.reset_pnm_groups(v_cycle, 'group_showcase', true);
  perform ats_test._test_reset();
  if v_states = array[
       'These groups have 1 group note, which would be deleted with them.',
       'This group has 1 group note, which would be deleted with it.']
     and v_n = 1
     and not exists (select 1 from pnm_groups where cycle_id = v_cycle and stage = 'group_showcase') then
    v_passed := v_passed + 1; raise notice '  [PASS] H6: groups with notes go only when the admin says so';
  else
    raise exception '  [FAIL] H6: %', v_states;
  end if;

  raise notice '=======================================================';
  raise notice 'Group actions suite complete: % / % tests PASSED', v_passed, v_tests;
  raise notice '=======================================================';
  if v_passed <> v_tests then
    raise exception 'Group actions suite failed: % tests failed', v_tests - v_passed;
  end if;
end;
$$;

rollback;

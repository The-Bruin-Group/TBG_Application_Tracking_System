-- ===========================================================================
-- Yes/No deliberation votes (#198).
--
--   V1. The tally counts Yes and No for one round of one cycle only.
--   V2. Old 1-5 votes and removed votes are not counted.
--   V3. Voting Yes/No, then removing it, leaves an old 1-5 vote unchanged.
--   V4. Anything but yes or no is refused.
-- ===========================================================================

begin;

insert into cycles (id, name, season, year, current_stage, current_phase, applications_open_at, applications_close_at)
values ('19800000-0000-4000-8000-0000000000c1', 'Votes', 'fall', 2046, 'coffee_chat', 'deliberation',
        now() - interval '9 days', now() - interval '1 day');
insert into auth.users (id, email, raw_user_meta_data)
select ('19800000-0000-4000-8000-00000000000' || n)::uuid, 'voter' || n || '@bruingroup.org',
       '{"first_name":"Vo","last_name":"Ter"}'
  from generate_series(1, 4) n;
insert into applications (id, cycle_id, first_name, last_name, email, grad_year, standing, majors, gpa, gpa_type)
select ('19800000-0000-4000-8000-0000000000a' || n)::uuid, '19800000-0000-4000-8000-0000000000c1',
       'Joe', 'Bruin', 'vote' || n || '@ucla.test', 2049, 'freshman', 'Economics', 3.8, 'college'
  from generate_series(1, 2) n;

-- a1: two Yes, one No, one removed; plus a Yes in another round.
-- a2: only an old 1 ("Low") and an old 5 ("High").
insert into deliberation_votes (cycle_id, application_id, user_id, stage, score, vote)
select '19800000-0000-4000-8000-0000000000c1', ('19800000-0000-4000-8000-0000000000a' || v.app)::uuid,
       ('19800000-0000-4000-8000-00000000000' || v.voter)::uuid, v.stage::stage, v.score, v.vote
  from (values (1, 1, 'coffee_chat', null, 'yes'), (1, 2, 'coffee_chat', 1, 'yes'),
               (1, 3, 'coffee_chat', null, 'no'),  (1, 4, 'coffee_chat', null, null),
               (1, 1, 'group_showcase', null, 'yes'),
               (2, 1, 'coffee_chat', 1, null),     (2, 2, 'coffee_chat', 5, null)
       ) v(app, voter, stage, score, vote);

do $$
declare
  c_cycle constant uuid := '19800000-0000-4000-8000-0000000000c1';
  c_a1    constant uuid := '19800000-0000-4000-8000-0000000000a1';
  c_a2    constant uuid := '19800000-0000-4000-8000-0000000000a2';
  v_row   record;
  v_state text;
begin
  select * into v_row from deliberation_vote_tally(c_cycle, 'coffee_chat') where application_id = c_a1;
  if v_row.yes_votes is distinct from 2 or v_row.no_votes is distinct from 1 then
    raise exception '  [FAIL] V1: expected 2 yes and 1 no, got % and %', v_row.yes_votes, v_row.no_votes;
  end if;
  raise notice '  [PASS] V1: one round is tallied on its own';

  if exists (select 1 from deliberation_vote_tally(c_cycle, 'coffee_chat') where application_id = c_a2) then
    raise exception '  [FAIL] V2: an old 1-5 vote was counted';
  end if;
  raise notice '  [PASS] V2: old and removed votes are not counted';

  update deliberation_votes set vote = 'no'
   where application_id = c_a2 and score = 1;
  update deliberation_votes set vote = null
   where application_id = c_a2 and score = 1;
  if (select array_agg(score order by score) from deliberation_votes where application_id = c_a2) <> array[1, 5] then
    raise exception '  [FAIL] V3: an old vote changed';
  end if;
  raise notice '  [PASS] V3: old votes are kept';

  begin
    update deliberation_votes set vote = 'maybe' where application_id = c_a1;
  exception when check_violation then v_state := sqlstate;
  end;
  if v_state is null then raise exception '  [FAIL] V4: a vote of maybe was accepted'; end if;
  raise notice '  [PASS] V4: only yes and no are accepted';
end;
$$;

rollback;

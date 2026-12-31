-- ===========================================================================
-- resume_round_counts(): the admin home's counts for the resume round.
--
--   C1. Judged needs a submitted comparison with a winner; people in no
--       comparison are unassigned; unsubmitted comparisons are drafts.
--   C2. People decided, withdrawn or in a later round are not counted, but
--       comparisons against them still count for the other person.
--   C3. Another cycle's people and comparisons are left out.
--   C4. A cycle with nobody in it gives one row of zeros.
-- ===========================================================================

begin;

insert into cycles (id, name, season, year, applications_open_at, applications_close_at)
select ('c0170000-0000-4000-8000-0000000000c' || n)::uuid, 'Counts ' || n, 'fall', 2060 + n,
       now() - interval '9 days', now() - interval '1 day'
  from generate_series(1, 3) n;
insert into auth.users (id, email, raw_user_meta_data)
values ('c0170000-0000-4000-8000-000000000001', 'counts@bruingroup.org', '{"first_name":"Co","last_name":"Unts"}');

-- a1-a5 wait on a decision, a6 was rejected, a7 withdrew, a8 moved on; b1-b2 are in cycle 2.
insert into applications (id, cycle_id, first_name, last_name, email, grad_year, standing, majors, gpa, gpa_type, stage, status)
select ('c0170000-0000-4000-8000-0000000000' || v.id)::uuid, ('c0170000-0000-4000-8000-0000000000c' || v.cycle)::uuid,
       'Joe', 'Bruin', 'counts-' || v.id || '@ucla.test', 2064, 'freshman', 'Economics', 3.8, 'college', v.stage::stage, v.status::application_status
  from (values ('a1', 1, 'application', 'in_progress'), ('a2', 1, 'application', 'in_progress'),
               ('a3', 1, 'application', 'in_progress'), ('a4', 1, 'application', 'in_progress'),
               ('a5', 1, 'application', 'in_progress'), ('a6', 1, 'application', 'rejected'),
               ('a7', 1, 'application', 'withdrawn'),   ('a8', 1, 'coffee_chat', 'in_progress'),
               ('b1', 2, 'application', 'in_progress'), ('b2', 2, 'application', 'in_progress')) v(id, cycle, stage, status);

-- a1 beat a2 (submitted). a3 v a4 has a winner but is not submitted. a4 lost to
-- a8, who has moved on. a5 is in nothing. a6 v a7 is not submitted.
insert into pairwise_comparisons (cycle_id, reviewer_id, pool, application_a_id, application_b_id, winner_application_id, submitted_at)
select ('c0170000-0000-4000-8000-0000000000c' || v.cycle)::uuid, 'c0170000-0000-4000-8000-000000000001', 'freshman',
       ('c0170000-0000-4000-8000-0000000000' || v.a)::uuid, ('c0170000-0000-4000-8000-0000000000' || v.b)::uuid,
       ('c0170000-0000-4000-8000-0000000000' || v.winner)::uuid, case when v.done then now() end
  from (values (1, 'a1', 'a2', 'a1', true), (1, 'a3', 'a4', 'a3', false), (1, 'a4', 'a8', 'a8', true),
               (1, 'a6', 'a7', null, false), (2, 'b1', 'b2', 'b1', false)) v(cycle, a, b, winner, done);

do $$
declare
  v_row record;
  v_n   integer;
begin
  select * into v_row from resume_round_counts('c0170000-0000-4000-8000-0000000000c1');
  if v_row.reviewed <> 3 or v_row.unassigned <> 1 or v_row.drafts <> 2 then
    raise exception '  [FAIL] C1/C2: expected 3 judged, 1 unassigned, 2 drafts, got %', v_row;
  end if;
  raise notice '  [PASS] C1: judged, unassigned and drafts are counted';
  raise notice '  [PASS] C2: only people waiting on a decision are counted';

  select * into v_row from resume_round_counts('c0170000-0000-4000-8000-0000000000c2');
  if v_row.reviewed <> 0 or v_row.unassigned <> 0 or v_row.drafts <> 1 then
    raise exception '  [FAIL] C3: another cycle was counted, got %', v_row;
  end if;
  raise notice '  [PASS] C3: cycles are counted apart';

  select count(*), min(reviewed + unassigned + drafts) as total into v_row
    from resume_round_counts('c0170000-0000-4000-8000-0000000000c3');
  if v_row.count <> 1 or v_row.total <> 0 then
    raise exception '  [FAIL] C4: expected one row of zeros, got %', v_row;
  end if;
  raise notice '  [PASS] C4: an empty cycle is zeros';
end;
$$;

rollback;

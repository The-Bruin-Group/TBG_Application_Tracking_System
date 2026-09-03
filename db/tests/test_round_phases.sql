begin;
select plan(12);

-- Create users
insert into users (id, full_name, email, role) values
  ('00000000-0000-0000-0000-000000000001', 'Admin', 'admin@ucla.edu', 'admin'),
  ('00000000-0000-0000-0000-000000000002', 'Staff', 'staff@ucla.edu', 'member'),
  ('00000000-0000-0000-0000-000000000003', 'Applicant', 'app@ucla.edu', 'applicant');

-- Become admin
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-0000-0000-000000000001"}', true);

-- Create a cycle
select create_cycle(
  'Phase Test',
  'fall',
  2030,
  now(),
  now() + interval '1 day',
  10,
  null,
  true
);

-- Get cycle ID
do $$
declare
  v_cycle_id uuid;
  v_app_id uuid;
begin
  select id into v_cycle_id from cycles where year = 2030;

  -- Phase should be setup
  perform is(
    (select current_phase::text from cycles where id = v_cycle_id),
    'setup',
    'Newly created cycle starts in setup phase'
  );

  -- Import an applicant
  perform import_applications(
    '[{"email": "app@ucla.edu", "first_name": "Test", "last_name": "App", "grad_year": 2030, "majors": "CS", "gpa": 4.0}]'::jsonb,
    false,
    v_cycle_id
  );
  
  select id into v_app_id from applications where cycle_id = v_cycle_id limit 1;

  -- Advance stage to coffee_chat so we can generate groups
  update cycles set current_stage = 'coffee_chat' where id = v_cycle_id;
  update applications set stage = 'coffee_chat' where cycle_id = v_cycle_id;

  -- Test group generation (should succeed in setup)
  perform lives_ok(
    format('select generate_pnm_groups(%L::uuid, ''coffee_chat''::stage)', v_cycle_id),
    'Generating groups succeeds in setup phase'
  );

  -- Advance phase to grading
  update cycles set current_phase = 'grading' where id = v_cycle_id;

  -- Verify phase
  perform is(
    (select current_phase::text from cycles where id = v_cycle_id),
    'grading',
    'Updated phase to grading'
  );

  -- Become staff to test review writing
  perform set_config('request.jwt.claims', '{"sub": "00000000-0000-0000-0000-000000000002"}', true);

  -- Write review in grading phase (should succeed)
  perform lives_ok(
    format('insert into reviews (application_id, reviewer_id, stage) values (%L, ''00000000-0000-0000-0000-000000000002'', ''coffee_chat'')', v_app_id),
    'Staff can write review during grading phase'
  );

  -- Claim a group in grading phase (should succeed)
  perform lives_ok(
    'select claim_pnm_group_reviews(id) from pnm_groups where stage = ''coffee_chat'' limit 1',
    'Staff can claim PNM group during grading phase'
  );

  -- Become admin again
  perform set_config('request.jwt.claims', '{"sub": "00000000-0000-0000-0000-000000000001"}', true);

  -- Advance phase to deliberation
  update cycles set current_phase = 'deliberation' where id = v_cycle_id;

  -- Verify phase
  perform is(
    (select current_phase::text from cycles where id = v_cycle_id),
    'deliberation',
    'Updated phase to deliberation'
  );

  -- Become staff
  perform set_config('request.jwt.claims', '{"sub": "00000000-0000-0000-0000-000000000002"}', true);

  -- Try to update review in deliberation phase (should fail)
  perform throws_ok(
    format('update reviews set note_fields = ''{"notes": "test"}''::jsonb where application_id = %L and reviewer_id = ''00000000-0000-0000-0000-000000000002''', v_app_id),
    'P0001',
    'reviews can only be edited during the grading phase',
    'Staff cannot edit review during deliberation phase'
  );

  -- Try to write new review in deliberation phase (should fail)
  perform throws_ok(
    format('insert into reviews (application_id, reviewer_id, stage) values (%L, ''00000000-0000-0000-0000-000000000002'', ''application'')', v_app_id),
    'P0001',
    'reviews can only be edited during the grading phase',
    'Staff cannot insert review during deliberation phase'
  );

  -- Become admin
  perform set_config('request.jwt.claims', '{"sub": "00000000-0000-0000-0000-000000000001"}', true);

  -- Advance phase to closed
  update cycles set current_phase = 'closed' where id = v_cycle_id;

  -- Become staff
  perform set_config('request.jwt.claims', '{"sub": "00000000-0000-0000-0000-000000000002"}', true);

  -- Try to update review in closed phase (should fail)
  perform throws_ok(
    format('update reviews set note_fields = ''{"notes": "test2"}''::jsonb where application_id = %L and reviewer_id = ''00000000-0000-0000-0000-000000000002''', v_app_id),
    'P0001',
    'reviews can only be edited during the grading phase',
    'Staff cannot edit review during closed phase'
  );

  -- Claim a group in closed phase (should fail)
  perform throws_ok(
    'select claim_pnm_group_reviews(id) from pnm_groups where stage = ''coffee_chat'' limit 1',
    'P0001',
    'groups can only be claimed during the setup or grading phases',
    'Staff cannot claim PNM group during closed phase'
  );

  -- Become admin
  perform set_config('request.jwt.claims', '{"sub": "00000000-0000-0000-0000-000000000001"}', true);

  -- Test group generation in closed phase (should fail)
  perform throws_ok(
    format('select generate_pnm_groups(%L::uuid, ''group_showcase''::stage)', v_cycle_id),
    'P0001',
    'groups can only be generated during the setup phase',
    'Generating groups fails in closed phase'
  );

end $$;

select * from finish();
rollback;

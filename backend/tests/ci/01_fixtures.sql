-- ===========================================================================
-- CI-only test fixtures. Apply AFTER the auth shim and backend/schema.sql, and
-- BEFORE the RLS and delete-cycle suites.
--
-- 1. Grants the base-table privileges Supabase gives `authenticated` / `anon`
--    out of the box. schema.sql only grants the handful of views and RPCs it
--    touches, so without these the RLS suite would fail on a missing privilege
--    instead of exercising the policy under test. RLS stays the real gate.
-- 2. Seeds the exact accounts, cycle, and applications both suites reference by
--    hardcoded UUID: Priya (admin), Marcus (member), Jordan & Avery (applicants).
--    Inserting into auth.users fires on_auth_user_created, which creates each
--    matching public.users row with the role from staff_allowlist.
-- ===========================================================================

-- 1. Supabase-equivalent base grants.
grant usage on schema public to anon, authenticated, service_role;
grant all    on all tables    in schema public to authenticated, service_role;
grant all    on all sequences in schema public to authenticated, service_role;
grant execute on all functions in schema public to authenticated, service_role;
grant select on all tables    in schema public to anon;

-- 2a. The active cycle the RLS suite reads (v_cycle_id).
insert into cycles (
  id, name, season, year, current_stage,
  applications_open_at, applications_close_at,
  target_class_size, is_active
) values (
  '2e046f99-f56b-fd28-a968-da1be7685957',
  'Active Fall 2026 Cycle', 'fall', 2026, 'application',
  now() - interval '7 days', now() + interval '7 days',
  20, true
) on conflict (id) do nothing;

-- 2b. Allowlist entries so handle_new_user() assigns the staff roles.
insert into staff_allowlist (email, role, full_name) values
  ('priya.raman@bruingroup.org', 'admin',  'Priya Raman'),
  ('marcus.webb@bruingroup.org', 'member', 'Marcus Webb')
on conflict (email) do nothing;

-- 2c. The four accounts (the trigger creates the public.users rows).
insert into auth.users (id, email, raw_user_meta_data) values
  ('0077ee7a-934a-9566-24ff-30e69dad8fbd', 'priya.raman@bruingroup.org',
     '{"first_name":"Priya","last_name":"Raman"}'::jsonb),
  ('92f73694-3e5b-cc8a-2b34-ab3f398adf95', 'marcus.webb@bruingroup.org',
     '{"first_name":"Marcus","last_name":"Webb"}'::jsonb),
  ('553ac317-f9ba-be33-1016-91e2ad3c9423', 'jordan.ellis@uclabruin.test',
     '{"first_name":"Jordan","last_name":"Ellis"}'::jsonb),
  ('f42bd945-a421-0f8a-5a76-ce48ef279f07', 'avery.chen@uclabruin.test',
     '{"first_name":"Avery","last_name":"Chen"}'::jsonb)
on conflict (id) do nothing;

-- 2d. One application each for the two applicants in the active cycle.
insert into applications (
  id, cycle_id, applicant_id, first_name, last_name, email,
  grad_year, standing, pool, majors, gpa, gpa_type, stage, status
) values
  ('a1111111-1111-1111-1111-111111111111',
   '2e046f99-f56b-fd28-a968-da1be7685957',
   '553ac317-f9ba-be33-1016-91e2ad3c9423',
   'Jordan', 'Ellis', 'jordan.ellis@uclabruin.test',
   2027, 'junior', 'sophomore_plus', 'Business Economics', 3.80, 'college',
   'application', 'in_progress'),
  ('a2222222-2222-2222-2222-222222222222',
   '2e046f99-f56b-fd28-a968-da1be7685957',
   'f42bd945-a421-0f8a-5a76-ce48ef279f07',
   'Avery', 'Chen', 'avery.chen@uclabruin.test',
   2028, 'sophomore', 'sophomore_plus', 'Computer Science', 3.90, 'college',
   'application', 'in_progress')
on conflict (id) do nothing;

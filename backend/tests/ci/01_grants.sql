-- ===========================================================================
-- CI-only Supabase base grants. Apply AFTER the auth shim and backend/schema.sql,
-- BEFORE the suites.
--
-- This is platform emulation, NOT test data: on a real project Supabase grants
-- `authenticated` / `anon` these base-table privileges out of the box, and
-- schema.sql only grants the handful of views and RPCs it defines. Without them a
-- role-switching test would fail on a missing privilege instead of exercising the
-- policy under test. RLS remains the real gate.
--
-- The suites seed their own accounts, cycles, and applications now — there is no
-- fixture data here.
-- ===========================================================================

grant usage   on schema public to anon, authenticated, service_role;
grant all     on all tables    in schema public to authenticated, service_role;
grant all     on all sequences in schema public to authenticated, service_role;
grant execute on all functions  in schema public to authenticated, service_role;
grant select  on all tables    in schema public to anon;

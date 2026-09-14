-- ===========================================================================
-- CI-only Supabase platform grants. Apply AFTER the auth shim and BEFORE
-- db/schema.sql (or the base schema and migrations), then run the suites.
--
-- This is platform emulation, NOT test data. A real Supabase project sets these
-- up when it is created, before any of our schema exists: default privileges
-- that grant each new table, sequence and function in `public` to the API
-- roles. schema.sql and the migrations then revoke what they must.
--
-- It used to run AFTER the schema as blanket `grant ... on all ...`, which
-- quietly re-granted everything the schema had revoked: the internal *_core
-- functions came back for the service role, custom_access_token_hook for
-- authenticated, and stage 3b's function lockdown would have been invisible.
-- Running first, as Supabase does, lets every revoke in the schema stand — so a
-- missing revoke shows up in the suites instead of only in production.
--
-- Table privileges stay as the suites have always had them (anon may only
-- read); RLS remains the gate for tables until stage 4.
-- ===========================================================================

grant usage on schema public to anon, authenticated, service_role;

alter default privileges for role postgres in schema public
  grant all on tables to authenticated, service_role;
alter default privileges for role postgres in schema public
  grant select on tables to anon;
alter default privileges for role postgres in schema public
  grant all on sequences to authenticated, service_role;
alter default privileges for role postgres in schema public
  grant execute on functions to anon, authenticated, service_role;

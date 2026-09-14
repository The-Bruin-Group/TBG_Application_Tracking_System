-- Stage 4a: client roles lose the last of their access to schema public.
--
-- Since stage 2 the browser reads and writes nothing through PostgREST: every
-- request goes to the Worker, which authorizes it and uses the service key.
-- Stage 3 took the functions (3b) and every write (3d) from anon and
-- authenticated. What was left was reading: a signed-in session could still
-- query tables and views directly, limited only by the RLS policies — a second
-- copy of rules the Worker enforces, maintained separately and invisible to its
-- tests. This removes that route, so the Worker's rules are the only ones.
--
--   * SELECT on every public table, view and sequence is revoked from anon and
--     authenticated, and default privileges stop new ones being granted.
--   * USAGE on schema public is revoked from them AND from PUBLIC. Postgres
--     grants USAGE on public to PUBLIC by default and Supabase keeps it, so
--     revoking from anon and authenticated alone would change nothing — they'd
--     still inherit it. Without USAGE, PostgREST refuses anything in public to
--     those roles before looking at a single object.
--
-- Roles that keep USAGE, all by explicit grant: postgres (owner) and
-- service_role (the Worker) — plus two leftovers 4d removes: app_backend, the
-- old backend's unused login role (4d.1), and supabase_auth_admin, granted it
-- for custom_access_token_hook, a function never registered as an Auth hook
-- (4d.2). Superusers and the pg_read_all_data roles don't need one. Supabase's other login roles lose the
-- access they only inherited through PUBLIC; none reads our schema — PostgREST's
-- authenticator acts as the request's role, and Storage evaluates its policies
-- as the request's role, whose signed-URL uploads and downloads are checked
-- against the token rather than those policies (verified on a local stack).
--
-- Must come before stage 4b: two views the Worker reads drop their is_staff()
-- filter there, and those views read with their owner's rights, so they must
-- already be unreachable to client roles.
--
-- db/schema.sql carries the same statements at its end.

begin;

revoke select on all tables in schema public from anon, authenticated;
revoke select on all sequences in schema public from anon, authenticated;

revoke usage on schema public from public, anon, authenticated;
grant usage on schema public to service_role;

alter default privileges for role postgres in schema public
  revoke select on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke select on sequences from anon, authenticated;

commit;

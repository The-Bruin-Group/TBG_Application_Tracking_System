-- Stage 4d.1: drop the app_backend login role.
--
-- Migration 034 created app_backend for the old backend, which connected
-- directly to Postgres and ran each request as `authenticated` so RLS would
-- apply. Nothing connects as it now: the Worker reaches the database through
-- PostgREST with the service key. It held only USAGE on schema public and
-- membership in authenticated — but it is a LOGIN role, so any password ever
-- set on it would be a standing way in. Dropping it removes that.
--
-- Its privileges are revoked first (DROP ROLE refuses while any remain, and a
-- CONNECT grant may have been made by hand at deploy time, as 034 suggested).
-- If it still holds anything this doesn't know about, DROP ROLE fails and the
-- migration rolls back rather than guessing. Membership in authenticated goes
-- with the role. Verified as the non-superuser postgres of a Supabase image.
--
-- db/schema.sql no longer creates it.

begin;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'app_backend') then
    execute 'revoke usage on schema public from app_backend';
    execute format('revoke all on database %I from app_backend', current_database());
    execute 'drop role app_backend';
  end if;
end;
$$;

commit;

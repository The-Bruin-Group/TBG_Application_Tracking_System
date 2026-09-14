-- Stage 0 of moving authorization into the Worker: the service key counts as an
-- admin inside the database.
--
-- The Worker is taking over "who may do this" checks and will call PostgREST
-- with the service-role key. That key already bypasses every RLS policy, but the
-- protection triggers (protect_application_stage_status, protect_review_phase,
-- ...) and the guards at the top of the SECURITY DEFINER functions ask
-- current_role_is('admin') / is_staff(), which read auth.uid(). A service-role
-- request has no auth.uid(), so today those treat the Worker as the most
-- restrictive non-admin: an admin route that advanced a candidate through the
-- service key would be refused, and an insert would have its stage coerced.
--
-- This grants the service key nothing new — it can already write any row. It
-- only stops the old checks from rejecting the Worker while routes move over one
-- at a time. Browser requests (role 'authenticated' / 'anon') are unaffected.
--
-- The role is read from the PostgREST request's verified JWT claims, never from
-- the connection's current_user: inside a SECURITY DEFINER function current_user
-- is the function owner, while the claims still describe the caller. A direct
-- connection (SQL editor, migrations, psql) carries no claims and so is not the
-- service role here.
--
-- Temporary. The final lockdown drops current_role_is, is_staff and this helper
-- together once no policy, trigger, or function consults them.
--
-- db/schema.sql carries the same definitions.

begin;

create or replace function is_service_role() returns boolean
language sql stable set search_path = public as $$
  select coalesce(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
    ''
  ) = 'service_role';
$$;

comment on function is_service_role() is
  'True for a PostgREST request made with the service-role key. Temporary: see the Worker authorization migration.';

-- Only 'admin' is widened. current_role_is('member') is read by one storage/table
-- policy, and policies never apply to the service role anyway.
create or replace function current_role_is(target role) returns boolean
language sql stable security definer set search_path = public as $$
  select (target = 'admin' and is_service_role())
      or exists (
        select 1 from users
        where id = auth.uid() and role = target and is_active
      );
$$;

create or replace function is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select is_service_role()
      or exists (
        select 1 from users
        where id = auth.uid() and role in ('admin', 'member') and is_active
      );
$$;

commit;

-- Stage 3b: only the Worker's service key can call the database's functions.
--
-- The browser calls no database function any more (stage 2): every read and
-- write goes through the Worker, which authorizes the request and then calls
-- the database with the service key. Yet `anon` and `authenticated` could still
-- call almost every public function directly through PostgREST — 58 for
-- `authenticated`, 36 of them for `anon` too — each relying on a check inside
-- its own body (current_role_is / is_staff) to refuse the wrong caller.
--
-- This takes EXECUTE away from PUBLIC, anon and authenticated on every public
-- function but three, so the grant becomes the boundary: a function that isn't
-- executable can't be misused, whatever its body checks. The service role keeps
-- the EXECUTE it has (functions revoked from it on purpose, the internal *_core
-- helpers, stay revoked).
--
-- Kept, until stage 4 drops them with the RLS policies: current_role_is,
-- is_staff and reviewer_may_see_names. RLS policies and three views call them,
-- and a policy or view evaluates its functions with the querying role's rights.
--
-- Trigger functions lose EXECUTE too. That is safe: Postgres checks EXECUTE on
-- a trigger function when the trigger is created, not each time it fires.
-- custom_access_token_hook keeps its explicit grant to supabase_auth_admin,
-- which Supabase Auth calls it as.
--
-- New functions: Postgres grants EXECUTE on every new function to PUBLIC by
-- default, and Supabase adds anon and authenticated for schema public. Both are
-- removed for functions this role (postgres, which migrations run as) creates,
-- so a future migration can't quietly reopen the surface. The PUBLIC default is
-- global — Postgres can't revoke a global default per schema — but postgres
-- only creates functions in public. service_role keeps its default grant.
--
-- db/schema.sql carries the same statements at its end.

begin;

do $$
declare
  fn regprocedure;
begin
  for fn in
    select p.oid::regprocedure
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      -- extension-owned functions (citext's) are the extension's business
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
      and p.proname not in ('current_role_is', 'is_staff', 'reviewer_may_see_names')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', fn);
  end loop;
end;
$$;

alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres in schema public revoke execute on functions from anon, authenticated;

commit;

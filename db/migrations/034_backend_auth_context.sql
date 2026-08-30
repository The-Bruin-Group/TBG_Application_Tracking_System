-- 034_backend_auth_context.sql
-- Slice 1.5 of the backend migration: make RLS and the stage/status triggers real
-- defense-in-depth for the FastAPI backend's writes, using PostgREST-style
-- impersonation.
--
-- Before this, the backend connected with a privileged/null-principal credential
-- and RLS/triggers were effectively skipped (auth.uid() was null). Now the backend
-- connects as a dedicated NON-owner, NON-bypassrls login role and, per request,
-- sets the verified JWT claims and `SET LOCAL ROLE authenticated` inside the
-- transaction — so every backend write is subject to exactly the same policies as
-- the browser's authenticated user was.
--
-- Mirrored into db/schema.sql per the dual-schema rule.

-- ---------------------------------------------------------------------------
-- 1. Dedicated login role for the backend service.
-- ---------------------------------------------------------------------------
-- NOT the table owner. NOBYPASSRLS, so RLS always applies. NOINHERIT, so it holds
-- no privileges of its own and must explicitly `SET ROLE authenticated` per
-- request — exactly like PostgREST's `authenticator`. A leak of its credential
-- therefore grants nothing beyond what an authenticated end-user can already do,
-- gated by RLS.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'app_backend') then
    create role app_backend login noinherit nobypassrls;
  else
    alter role app_backend noinherit nobypassrls;
  end if;
end$$;

-- May assume the authenticated role (and only that) per request.
grant authenticated to app_backend;
grant usage on schema public to app_backend;

-- CONNECT is database-specific; grant it at deploy time against the real db name:
--   grant connect on database <database> to app_backend;
-- Also set a password out-of-band (ALTER ROLE app_backend PASSWORD '...') and use
-- it in the server's DATABASE_URL.

-- ---------------------------------------------------------------------------
-- 2. Fail-closed stage/status protection.
-- ---------------------------------------------------------------------------
-- Previously these skipped enforcement whenever `auth.uid()` was null, which meant
-- any null-principal connection could set an arbitrary stage/status. The backend
-- now always impersonates a real principal, so that escape hatch is removed: a
-- null principal is treated as the most-restrictive (non-admin) writer, and the
-- invariant holds unconditionally for every RLS-subject writer. Genuinely trusted
-- maintenance (the bypassrls owner / service_role) is unaffected because those
-- sessions are not subject to these enforcement paths in practice (they write only
-- default-stage rows), and admins (auth.uid() -> admin) still pass.

create or replace function protect_application_stage_status() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') then
    if (new.stage is distinct from old.stage) then
      raise exception 'only administrators can modify application stage' using errcode = '42501';
    end if;
    if (new.status is distinct from old.status) then
      raise exception 'only administrators can modify application status' using errcode = '42501';
    end if;
    if (new.pool is distinct from old.pool) then
      raise exception 'only administrators can modify application pool' using errcode = '42501';
    end if;
    if (new.cycle_id is distinct from old.cycle_id) then
      raise exception 'only administrators can modify application cycle_id' using errcode = '42501';
    end if;
    if (new.applicant_id is distinct from old.applicant_id) then
      raise exception 'only administrators can reassign applicant_id' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create or replace function protect_application_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') then
    if new.stage is distinct from 'application' then
      new.stage := 'application';
    end if;
    if new.status is distinct from 'in_progress' then
      new.status := 'in_progress';
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Applicant self-insert RLS for the five submission tables.
-- ---------------------------------------------------------------------------
-- Verified present already (no change required):
--   applications          -> applications_insert_self  (applicant_id = auth.uid())
--   application_responses  -> responses_write_own       (own application, cycle open)
--   documents              -> documents_write_own       (own application, cycle open)
--   demographics           -> demographics_insert_self  (own application)
--   application_events      -> application_events_insert (applicant self-insert of an
--                              event for THEIR OWN application where actor_id =
--                              auth.uid(); the atomic submission's audit row satisfies
--                              this branch, so the transaction commits under
--                              impersonation).
-- No new policy is added: the existing application_events_insert policy already
-- permits the self-submission audit row, so a narrower duplicate would be redundant.

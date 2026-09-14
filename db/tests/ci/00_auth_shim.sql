-- ===========================================================================
-- CI-only Supabase compatibility shim.
--
-- db/schema.sql targets a Supabase database, which supplies objects a bare
-- PostgreSQL image does not: the `auth` schema (auth.users, auth.uid()) and the
-- anon / authenticated / service_role roles that policies are granted to. This
-- file stands those up so the schema can be applied and the RLS suite can switch
-- roles the way PostgREST does.
--
-- Apply this BEFORE db/schema.sql. It is never applied to a real database —
-- Supabase owns these objects there.
-- ===========================================================================

-- schema.sql also declares this (if not exists); auth.users.email needs it here.
create extension if not exists citext;

-- PostgREST's roles. Policies in schema.sql are `grant ... to authenticated`,
-- and the test harness does `set_config('role', ...)` to impersonate each one.
-- service_role bypasses RLS exactly as it does on Supabase.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
  -- GoTrue's own role on hosted Supabase. schema.sql no longer mentions it, but
  -- the migration replays do: 20260907120000 granted it the (never-registered)
  -- access-token hook function and 20260914210000 revokes that, and
  -- test_table_grants.sql W8 checks it holds nothing in public.
  if not exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    create role supabase_auth_admin nologin noinherit;
  end if;
end
$$;

-- The `auth` schema and the slice of auth.users the app actually reads: the FK
-- target for public.users and the columns handle_new_user() consults on insert.
create schema if not exists auth;
grant usage on schema auth to anon, authenticated, service_role;

create table if not exists auth.users (
  id                 uuid primary key,
  email              citext unique,
  raw_user_meta_data jsonb not null default '{}'::jsonb
);

-- auth.uid() reads the request's JWT `sub` claim, which the test harness sets via
-- set_config('request.jwt.claim.sub', ...). Same shape Supabase exposes.
create or replace function auth.uid() returns uuid
language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

-- The `storage` schema and the slice of storage.objects (bucket_id, name) that
-- the bucket policies in older migrations referred to. schema.sql defines none
-- since stage 4c, but the migration-apply and drift checks replay migrations
-- that created them (and 20260914190000, which drops them). Supabase's Storage
-- extension owns this table on a real project.
create schema if not exists storage;
grant usage on schema storage to anon, authenticated, service_role;

create table if not exists storage.objects (
  id        uuid primary key default gen_random_uuid(),
  bucket_id text,
  name      text
);

-- Bucket registry. Migrations that provision a bucket (013 documents, and the
-- staff avatars one) insert here, so the migration-apply check needs the table
-- to exist even though nothing in the suites reads it.
create table if not exists storage.buckets (
  id                 text primary key,
  name               text not null,
  public             boolean not null default false,
  file_size_limit    bigint,
  allowed_mime_types text[]
);
grant all on storage.objects, storage.buckets to authenticated, service_role;

-- 030 — Fix Applicant Portal RLS policies for responses, documents, and submissions
--
-- Background:
-- Migration 009 originally guarded `application_responses` and `documents` with
-- `a.submitted_at is null`. However, during application submission, `applications`
-- is created first with `submitted_at` set to current timestamp, causing the immediate
-- insert of `application_responses` and `documents` to violate RLS.
-- Additionally, candidates should be able to update their submission until the cycle's
-- `applications_close_at` deadline passes.
--
-- This migration updates RLS policies on `applications`, `application_responses`,
-- `documents`, and `storage.objects` to enforce deadline gating (`applications_close_at`)
-- rather than obsolete `submitted_at is null`.

begin;

-- ---------------------------------------------------------------------------
-- 1. applications update policy
-- ---------------------------------------------------------------------------
drop policy if exists applications_update on public.applications;

create policy applications_update on public.applications for update
  using (
    (
      applicant_id = auth.uid()
      and exists (
        select 1 from public.cycles c
        where c.id = applications.cycle_id
          and (c.applications_close_at is null or now() <= c.applications_close_at)
      )
    )
    or public.current_role_is('admin')
  )
  with check (
    (
      applicant_id = auth.uid()
      and exists (
        select 1 from public.cycles c
        where c.id = applications.cycle_id
          and (c.applications_close_at is null or now() <= c.applications_close_at)
      )
    )
    or public.current_role_is('admin')
  );

-- ---------------------------------------------------------------------------
-- 2. application_responses write policy
-- ---------------------------------------------------------------------------
drop policy if exists responses_write_own on public.application_responses;

create policy responses_write_own on public.application_responses for all
  using (
    public.current_role_is('admin')
    or exists (
      select 1 from public.applications a
      join public.cycles c on c.id = a.cycle_id
      where a.id = application_responses.application_id
        and a.applicant_id = auth.uid()
        and (c.applications_close_at is null or now() <= c.applications_close_at)
    )
  )
  with check (
    public.current_role_is('admin')
    or exists (
      select 1 from public.applications a
      join public.cycles c on c.id = a.cycle_id
      where a.id = application_responses.application_id
        and a.applicant_id = auth.uid()
        and (c.applications_close_at is null or now() <= c.applications_close_at)
    )
  );

-- ---------------------------------------------------------------------------
-- 3. documents write policy
-- ---------------------------------------------------------------------------
drop policy if exists documents_write_own on public.documents;

create policy documents_write_own on public.documents for all
  using (
    public.current_role_is('admin')
    or exists (
      select 1 from public.applications a
      join public.cycles c on c.id = a.cycle_id
      where a.id = documents.application_id
        and a.applicant_id = auth.uid()
        and (c.applications_close_at is null or now() <= c.applications_close_at)
    )
  )
  with check (
    public.current_role_is('admin')
    or exists (
      select 1 from public.applications a
      join public.cycles c on c.id = a.cycle_id
      where a.id = documents.application_id
        and a.applicant_id = auth.uid()
        and (c.applications_close_at is null or now() <= c.applications_close_at)
    )
  );

-- ---------------------------------------------------------------------------
-- 4. storage.objects policies for 'documents' bucket
-- ---------------------------------------------------------------------------
drop policy if exists documents_bucket_insert on storage.objects;
create policy documents_bucket_insert on storage.objects for insert
  with check (
    bucket_id = 'documents'
    and name ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/(resume|name_blocked_resume|headshot)\.(pdf|png|jpg|jpeg|webp)$'
    and (
      public.current_role_is('admin')
      or split_part(name, '/', 1)::uuid = auth.uid()
      or exists (
        select 1 from public.applications a
        join public.cycles c on c.id = a.cycle_id
        where a.id = split_part(name, '/', 1)::uuid
          and a.applicant_id = auth.uid()
          and (c.applications_close_at is null or now() <= c.applications_close_at)
      )
    )
  );

drop policy if exists documents_bucket_update on storage.objects;
create policy documents_bucket_update on storage.objects for update
  using (
    bucket_id = 'documents'
    and name ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/(resume|name_blocked_resume|headshot)\.(pdf|png|jpg|jpeg|webp)$'
    and (
      public.current_role_is('admin')
      or split_part(name, '/', 1)::uuid = auth.uid()
      or exists (
        select 1 from public.applications a
        join public.cycles c on c.id = a.cycle_id
        where a.id = split_part(name, '/', 1)::uuid
          and a.applicant_id = auth.uid()
          and (c.applications_close_at is null or now() <= c.applications_close_at)
      )
    )
  );

drop policy if exists documents_bucket_read on storage.objects;
create policy documents_bucket_read on storage.objects for select
  using (
    bucket_id = 'documents'
    and (
      public.current_role_is('admin')
      or split_part(name, '/', 1)::uuid = auth.uid()
      or exists (
        select 1
        from public.documents d
        left join public.applications a on a.id = d.application_id
        where d.storage_path = storage.objects.name
          and (
            (public.current_role_is('member') and d.kind = 'name_blocked_resume')
            or a.applicant_id = auth.uid()
          )
      )
    )
  );

commit;

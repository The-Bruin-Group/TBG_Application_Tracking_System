-- 013 — Document storage bucket and its access policies
--
-- The `documents` table has always recorded the mapping (application → file),
-- but the bucket that holds the actual bytes never existed, so nothing could be
-- uploaded and no reviewer could open a resume. This creates that bucket and,
-- more importantly, the storage-layer policies it needs.
--
-- Supabase enforces RLS TWICE for a stored file: once on `public.documents`
-- (the row — already handled in 009) and again on `storage.objects` (the bytes).
-- Until both agree, a signed URL could hand a member a file the table would
-- have hidden. So the policies below are a deliberate mirror of `documents_read`
-- and `documents_write_own` from migration 009 — same three roles, same rules,
-- expressed against the object path instead of the row.
--
-- Path convention (this is the contract the app and the seed script both follow):
--
--     {application_id}/{kind}.{ext}
--
-- e.g. `1f2e.../resume.pdf`, `1f2e.../name_blocked_resume.pdf`, `1f2e.../headshot.png`.
-- The application_id is the first path segment; `documents.storage_path` stores
-- this exact object name, which is what lets the read policy join back to the row.

begin;

-- ---------------------------------------------------------------------------
-- 1. The bucket
-- ---------------------------------------------------------------------------
-- Private (public = false): every read goes through a signed URL, never a
-- public link. PDFs for resumes, images for headshots; 10 MiB is generous for
-- either. `on conflict do nothing` keeps this migration re-runnable.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'documents',
  'documents',
  false,
  10485760,
  array['application/pdf', 'image/png', 'image/jpeg']
)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- 2. Read — mirror of documents_read (009)
-- ---------------------------------------------------------------------------
-- Admin sees everything; a member sees only name_blocked_resume; an applicant
-- sees only their own. Rather than re-derive `kind` from the path, we join to
-- `documents` where kind is authoritative — the same table the row-level policy
-- guards, so the two can never drift apart.
drop policy if exists documents_bucket_read on storage.objects;
create policy documents_bucket_read on storage.objects for select
  using (
    bucket_id = 'documents'
    and exists (
      select 1
      from public.documents d
      left join public.applications a on a.id = d.application_id
      where d.storage_path = storage.objects.name
        and (
          public.current_role_is('admin')
          or (public.current_role_is('member') and d.kind = 'name_blocked_resume')
          or a.applicant_id = auth.uid()
        )
    )
  );

-- ---------------------------------------------------------------------------
-- 3. Write — mirror of documents_write_own (009)
-- ---------------------------------------------------------------------------
-- An applicant may write their own document only while the application is still
-- unsubmitted; an admin may always write. On write there may be no `documents`
-- row to join to yet (the object and the row are created together), so the
-- application_id is read from the path. The regex pins the path to the exact
-- convention — a valid uuid first segment and a known kind/extension — which
-- both enforces the contract and makes the `::uuid` cast safe.
--
-- Split into insert/update/delete rather than `for all` so this stricter
-- predicate never widens the read policy above by being OR-ed into SELECT.
drop policy if exists documents_bucket_insert on storage.objects;
create policy documents_bucket_insert on storage.objects for insert
  with check (
    bucket_id = 'documents'
    and name ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/(resume|name_blocked_resume|headshot)\.(pdf|png|jpg|jpeg)$'
    and (
      public.current_role_is('admin')
      or exists (
        select 1 from public.applications a
        where a.id = split_part(name, '/', 1)::uuid
          and a.applicant_id = auth.uid()
          and a.submitted_at is null
      )
    )
  );

drop policy if exists documents_bucket_update on storage.objects;
create policy documents_bucket_update on storage.objects for update
  using (
    bucket_id = 'documents'
    and name ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/(resume|name_blocked_resume|headshot)\.(pdf|png|jpg|jpeg)$'
    and (
      public.current_role_is('admin')
      or exists (
        select 1 from public.applications a
        where a.id = split_part(name, '/', 1)::uuid
          and a.applicant_id = auth.uid()
          and a.submitted_at is null
      )
    )
  )
  with check (
    bucket_id = 'documents'
    and name ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/(resume|name_blocked_resume|headshot)\.(pdf|png|jpg|jpeg)$'
    and (
      public.current_role_is('admin')
      or exists (
        select 1 from public.applications a
        where a.id = split_part(name, '/', 1)::uuid
          and a.applicant_id = auth.uid()
          and a.submitted_at is null
      )
    )
  );

drop policy if exists documents_bucket_delete on storage.objects;
create policy documents_bucket_delete on storage.objects for delete
  using (
    bucket_id = 'documents'
    and name ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/(resume|name_blocked_resume|headshot)\.(pdf|png|jpg|jpeg)$'
    and (
      public.current_role_is('admin')
      or exists (
        select 1 from public.applications a
        where a.id = split_part(name, '/', 1)::uuid
          and a.applicant_id = auth.uid()
          and a.submitted_at is null
      )
    )
  );

commit;

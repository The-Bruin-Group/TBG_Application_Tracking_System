-- 014 — Fix storage bucket read policy for members
--
-- Migration 013 defined `documents_bucket_read` with an INNER JOIN to
-- `public.applications`. Because non-admin members have no SELECT policy on
-- `public.applications` (RLS restricts direct reads on `applications` to the
-- applicant and admins to preserve name-blindness), the INNER JOIN evaluated to
-- 0 rows for any member session.
--
-- This prevented members from generating signed URLs for name_blocked_resume
-- documents in storage, causing the frontend to fall back to placeholders.
--
-- Changing the join to a LEFT JOIN (while preserving role checks) ensures that
-- members can read `name_blocked_resume` files as intended, while admins can read
-- all documents and applicants can read their own.

begin;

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

commit;

-- 032 — Applicant Account Deletion RPC
--
-- Provides a secure, atomic method for applicants to exercise their right to be
-- forgotten by permanently deleting their account and purging all associated
-- data from the database (applications, responses, demographics, documents,
-- storage blobs, and Supabase Auth credentials).
--
-- Security Invariants:
-- 1. Must be authenticated (`auth.uid() is not null`).
-- 2. Strictly limited to `role = 'applicant'`. Staff accounts (admins, members)
--    cannot self-delete through this function to protect cycle deliberation integrity.

begin;

create or replace function delete_my_account()
returns jsonb
language plpgsql
security definer
set search_path = public, auth, storage
as $$
declare
  v_user_id uuid := auth.uid();
  v_role user_role;
begin
  if v_user_id is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  -- 1. Security check: only applicants may self-delete
  select role into v_role from public.users where id = v_user_id;
  if v_role is distinct from 'applicant' then
    raise exception 'staff accounts cannot be self-deleted via applicant portal' using errcode = '42501';
  end if;

  -- 2. Delete Supabase Storage objects (resumes, blind resumes, headshots)
  delete from storage.objects
  where bucket_id = 'documents'
    and (
      split_part(name, '/', 1)::uuid = v_user_id
      or exists (
        select 1 from public.applications a
        where a.applicant_id = v_user_id
          and a.id = split_part(name, '/', 1)::uuid
      )
    );

  -- 3. Delete from public.users (Cascades to applications, responses, demographics, documents, etc.)
  delete from public.users where id = v_user_id;

  -- 4. Delete Supabase Auth record
  delete from auth.users where id = v_user_id;

  return jsonb_build_object('ok', true, 'deleted_user_id', v_user_id);
end;
$$;

grant execute on function delete_my_account() to authenticated;

commit;

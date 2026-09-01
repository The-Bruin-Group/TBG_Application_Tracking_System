-- 041 — delete_my_account: stop deleting storage rows in SQL; return the paths
--
-- The same Supabase guard that broke delete_cycle (migration 040) also broke
-- delete_my_account: its `delete from storage.objects` raised
--
--   42501: Direct deletion from storage tables is not allowed.
--          Use the Storage API instead.
--
-- so account deletion 403'd for any applicant who had uploaded a document.
--
-- Unlike delete_cycle (an admin caller who may remove the blobs through the
-- Storage API under the existing documents_bucket_delete policy), an applicant
-- cannot remove their own SUBMITTED resume that way — that policy only allows an
-- owner to delete pre-submission. So the row deletion stays in this SECURITY
-- DEFINER function (it enforces "applicants only" via auth.uid()), and the caller
-- — the Cloudflare Worker's DELETE /api/account — removes the blobs with the
-- service role, which bypasses storage RLS. This function now returns the paths
-- to purge in `storage_paths` instead of deleting the objects itself.

begin;

create or replace function delete_my_account()
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_role    role;
  v_paths   text[];
begin
  if v_user_id is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  -- Only applicants may self-delete.
  select role into v_role from public.users where id = v_user_id;
  if v_role is distinct from 'applicant' then
    raise exception 'staff accounts cannot be self-deleted via applicant portal' using errcode = '42501';
  end if;

  -- Gather the applicant's document storage paths before their rows cascade
  -- away. The `documents` table is the source of truth for uploaded files; the
  -- caller removes the actual bytes through the Storage API using these paths.
  select coalesce(array_agg(d.storage_path), '{}')
    into v_paths
    from documents d
    join applications a on a.id = d.application_id
   where a.applicant_id = v_user_id;

  -- Delete from public.users (cascades applications, responses, demographics,
  -- documents, etc.) and the auth record.
  delete from public.users where id = v_user_id;
  delete from auth.users   where id = v_user_id;

  return jsonb_build_object(
    'ok', true,
    'deleted_user_id', v_user_id,
    'storage_paths', to_jsonb(v_paths)
  );
end;
$$;

grant execute on function delete_my_account() to authenticated;

commit;

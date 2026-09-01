-- 040 — delete_cycle: stop deleting storage rows in SQL; return the paths instead
--
-- delete_cycle purged the cohort's resume/headshot blobs with a direct
-- `delete from storage.objects`, on the assumption that a security-definer
-- function "bypasses storage RLS". It does not — and worse, Supabase now guards
-- the storage tables with a trigger that rejects ALL direct DML on them:
--
--   ERROR 42501: Direct deletion from storage tables is not allowed.
--                Use the Storage API instead.
--
-- That guard fires before any row is touched, so every delete_cycle call failed
-- with a 403 and nothing was deleted. The function now does only its real job —
-- deleting the public-schema rows — and returns the list of storage paths in
-- `storage_paths`. The caller removes the actual bytes through the Storage API
-- (supabase.storage.from('documents').remove(...)), which the existing
-- documents_bucket_delete RLS policy already permits for admins.
--
-- (Migration 039 made application_responses.question_id ON DELETE CASCADE, so the
--  applications-before-cycle ordering is no longer required for correctness, but
--  it is kept — it is harmless and keeps the delete order explicit.)

begin;

create or replace function delete_cycle(p_cycle uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_paths text[];
begin
  if not current_role_is('admin') then
    raise exception 'only an admin may delete a cycle' using errcode = '42501';
  end if;

  if not exists (select 1 from cycles where id = p_cycle) then
    raise exception 'No such cycle.' using errcode = '22000';
  end if;

  if exists (select 1 from cycles where id = p_cycle and is_active) then
    raise exception 'Close the cycle before deleting it.' using errcode = '42501';
  end if;

  -- Gather storage object paths before deleting the document rows. The FK
  -- cascade removes the `documents` rows but never touches storage.objects, and
  -- SQL cannot delete those rows anyway (Supabase blocks it) — so the caller
  -- removes the bytes through the Storage API using these paths.
  select coalesce(array_agg(d.storage_path), '{}')
    into v_paths
    from documents d
    join applications a on a.id = d.application_id
   where a.cycle_id = p_cycle;

  -- Delete applications first so application_responses cascade away before the
  -- cycle cascade reaches questions.
  delete from applications where cycle_id = p_cycle;

  -- Cascades questions, referrals, pairwise_comparisons, pnm_groups,
  -- interview_slots, round_categories, rubric_bands (all ON DELETE CASCADE).
  delete from cycles where id = p_cycle;

  return jsonb_build_object(
    'id', p_cycle,
    'deleted', true,
    'storage_paths', to_jsonb(v_paths)
  );
end;
$$;

revoke all on function delete_cycle(uuid) from public, anon;
grant execute on function delete_cycle(uuid) to authenticated;

commit;

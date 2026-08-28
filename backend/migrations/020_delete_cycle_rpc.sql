-- 020 — Add delete_cycle RPC for permanently removing a recruitment cycle
--
-- Admins can create, activate, and close cycles, but never remove one — a cycle
-- started by mistake was stuck on the roster forever. This adds an admin-only
-- HARD delete that destroys a cycle and everything scoped to it.
--
-- The FK graph already does most of the work: every cycle-scoped table references
-- cycles(id) on delete cascade. But two things a bare `delete from cycles` gets
-- wrong, and this function handles:
--
--   1. Storage bytes. `documents` rows cascade away, but the actual files in the
--      `documents` storage bucket live in storage.objects and are NOT reached by
--      any FK cascade. They must be deleted explicitly, or every resume/headshot
--      for the cohort is leaked into the bucket. security definer runs as the
--      function owner, so it bypasses storage RLS to do this.
--
--   2. application_responses.question_id is ON DELETE RESTRICT. A cycle delete
--      cascades to both questions and applications; if Postgres reaches the
--      questions cascade while responses still exist, the RESTRICT aborts the
--      whole delete. So applications are deleted first (cascading their responses
--      away) before the cycle row goes.
--
-- Deleting the live cycle is refused — close it or make another live first, the
-- same guard close_cycle relies on. The whole thing is one transaction, so any
-- failure rolls back with nothing partially deleted.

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

  -- Gather storage object paths BEFORE any rows are deleted; the FK cascade will
  -- not touch storage.objects, so this is the only chance to find them.
  select coalesce(array_agg(d.storage_path), '{}')
    into v_paths
    from documents d
    join applications a on a.id = d.application_id
   where a.cycle_id = p_cycle;

  delete from storage.objects
   where bucket_id = 'documents' and name = any(v_paths);

  -- Delete applications first so application_responses cascade away before the
  -- cycle cascade reaches questions (question_id is ON DELETE RESTRICT).
  delete from applications where cycle_id = p_cycle;

  -- Cascades questions, referrals, pairwise_comparisons, pnm_groups,
  -- interview_slots, round_categories, rubric_bands (all ON DELETE CASCADE).
  delete from cycles where id = p_cycle;

  return jsonb_build_object('id', p_cycle, 'deleted', true);
end;
$$;

revoke all on function delete_cycle(uuid) from public, anon;
grant execute on function delete_cycle(uuid) to authenticated;

commit;

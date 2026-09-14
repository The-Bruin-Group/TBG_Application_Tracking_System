-- Account self-deletion, called by the Worker with the service key.
--
-- delete_my_account() worked out whose account to delete from auth.uid(), which
-- is empty under the service key. This takes the applicant explicitly; the
-- Worker has already established that the signed-in actor is that applicant.
--
-- Because it deletes whatever account it is handed — including the auth.users
-- row — nobody but the service role may run it:
--   * EXECUTE is revoked from anon and authenticated by name, not just from
--     PUBLIC: Supabase's default privileges grant EXECUTE on new public
--     functions to those roles directly.
--   * The body refuses any other caller too. CI cannot see a grant mistake (its
--     01_grants.sql re-grants every function to authenticated), and a grant
--     mistake here would let any signed-in user delete any applicant.
-- Refusing a non-applicant target stays here as well: it is about what this
-- function deletes, not about who asked, and it holds even if a caller passes
-- the wrong id.
--
-- delete_my_account() stays until the old Worker is gone (stage 3 drops it), so
-- a deploy that runs this migration before the new Worker is live still works.
--
-- db/schema.sql carries the same definition.

begin;

create or replace function delete_applicant_account(p_applicant uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_role  role;
  v_paths text[];
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'delete_applicant_account is callable only by the service role' using errcode = '42501';
  end if;

  select role into v_role from public.users where id = p_applicant;
  if not found then
    raise exception 'no such account' using errcode = 'P0002';
  end if;
  if v_role is distinct from 'applicant' then
    raise exception 'staff accounts cannot be self-deleted via applicant portal' using errcode = '42501';
  end if;

  -- The applicant's document paths, gathered before their rows cascade away;
  -- the Worker removes the bytes through the Storage API.
  select coalesce(array_agg(d.storage_path), '{}')
    into v_paths
    from documents d
    join applications a on a.id = d.application_id
   where a.applicant_id = p_applicant;

  -- Cascades to applications, responses, demographics, documents, ...
  delete from public.users where id = p_applicant;
  delete from auth.users where id = p_applicant;

  return jsonb_build_object(
    'ok', true,
    'deleted_user_id', p_applicant,
    'storage_paths', to_jsonb(v_paths)
  );
end;
$$;

revoke all on function delete_applicant_account(uuid) from public, anon, authenticated;
grant execute on function delete_applicant_account(uuid) to service_role;

commit;

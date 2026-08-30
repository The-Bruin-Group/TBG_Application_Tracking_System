-- 017 — Add close_cycle RPC for concluding recruitment cycles
--
-- Enables administrators to close an active recruitment cycle once the Decision
-- stage is reached, setting is_active to false and recording completion.

begin;

create or replace function close_cycle(p_cycle uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') then
    raise exception 'only an admin may close a cycle' using errcode = '42501';
  end if;

  if not exists (select 1 from cycles where id = p_cycle) then
    raise exception 'No such cycle.' using errcode = '22000';
  end if;

  update cycles
  set is_active = false,
      updated_at = now()
  where id = p_cycle;

  return jsonb_build_object('id', p_cycle, 'active', false);
end;
$$;

revoke all on function close_cycle(uuid) from public, anon;
grant execute on function close_cycle(uuid) to authenticated;

commit;

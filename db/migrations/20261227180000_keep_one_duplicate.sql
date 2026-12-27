-- ===========================================================================
-- Settle a pair of duplicate applications in one step (#178).
--
-- The Worker used to check the pair and then withdraw one, so two admins keeping
-- opposite applications at the same moment withdrew both.
-- ===========================================================================

begin;

-- Keep one of a pair and withdraw the other, checked and done while holding both
-- rows, so of two admins settling a pair differently the second is refused.
-- Recording a dismissal waits on the same rows, through its foreign keys.
create or replace function keep_one_duplicate_for_actor(
  p_keep     uuid,
  p_withdraw uuid,
  p_actor    uuid
)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_keep     application_status;
  v_withdraw application_status;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'keep_one_duplicate_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  perform 1 from applications where id in (p_keep, p_withdraw) order by id for update;
  select status into v_keep from applications where id = p_keep;
  select status into v_withdraw from applications where id = p_withdraw;

  if p_keep = p_withdraw or v_keep is null or v_withdraw is null then
    raise exception 'One of these applications no longer exists.' using errcode = 'PT409';
  end if;
  if v_keep = 'withdrawn' then
    raise exception 'The application you chose to keep has already been withdrawn, so nothing was changed.' using errcode = 'PT409';
  end if;
  if v_withdraw = 'withdrawn' then
    return;
  end if;
  if exists (
    select 1 from duplicate_dismissals
     where application_a_id = least(p_keep, p_withdraw) and application_b_id = greatest(p_keep, p_withdraw)
  ) then
    raise exception 'This pair has already been marked as different people, so nothing was changed.' using errcode = 'PT409';
  end if;
  if v_withdraw in ('accepted', 'rejected') then
    raise exception 'That application already has a decision, so it cannot be withdrawn as a duplicate.' using errcode = 'PT409';
  end if;

  perform apply_candidate_transition(
    array[p_withdraw], null, 'withdrawn',
    'Withdrawn by an admin as a duplicate of application ' || p_keep::text,
    p_actor, null, false
  );
end;
$$;

revoke all on function keep_one_duplicate_for_actor(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function keep_one_duplicate_for_actor(uuid, uuid, uuid) to service_role;

commit;

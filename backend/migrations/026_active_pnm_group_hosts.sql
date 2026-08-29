-- 026 — Active PNM group hosts tracking
--
-- Updates `claim_pnm_group_reviews` so that when a member or admin chooses a group,
-- their active presence in `pnm_group_hosts` reflects the latest group they joined
-- for that cycle and stage.
--
-- Prior review assignments and submitted grades are retained without change.

begin;

create or replace function claim_pnm_group_reviews(p_group uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  group_stage stage;
  group_cycle uuid;
  assigned_n integer;
begin
  if not is_staff() then
    raise exception 'only staff can claim PNM groups';
  end if;

  select stage, cycle_id into group_stage, group_cycle
  from pnm_groups
  where id = p_group;

  if group_stage is null then
    raise exception 'group not found';
  end if;

  -- Move the reviewer's active host presence to the new group for this round
  delete from pnm_group_hosts
  where member_id = auth.uid()
    and group_id in (
      select id from pnm_groups
      where cycle_id = group_cycle
        and stage = group_stage
    );

  insert into pnm_group_hosts (group_id, member_id)
  values (p_group, auth.uid())
  on conflict do nothing;

  -- Ensure review assignments exist for this group's applicants
  insert into review_assignments (application_id, reviewer_id, stage)
  select application_id, auth.uid(), group_stage
  from pnm_group_members
  where group_id = p_group
  on conflict do nothing;

  get diagnostics assigned_n = row_count;

  return jsonb_build_object(
    'group_id', p_group,
    'stage', group_stage,
    'assignments_created', assigned_n
  );
end;
$$;

commit;

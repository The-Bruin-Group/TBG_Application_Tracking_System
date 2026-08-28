-- 022 — Reset PNM groups
--
-- generate_pnm_groups is one-shot: it refuses to run once a cycle+stage has
-- groups. That leaves no way to pull in candidates who advance into a round
-- after groups were first drawn. This adds an admin reset that clears the
-- round's groups so generate_pnm_groups can run again from scratch — a full
-- reshuffle, which is what re-pools freshmen and sophomore+ candidates cleanly
-- once the roster has grown.
--
-- Deleting the groups cascades their members (pnm_group_members) and hosts
-- (pnm_group_hosts). The grading claims a host created when they picked a group
-- (review_assignments at this stage) are cleared too, so the reshuffle starts
-- clean and nobody is left assigned to a group that no longer exists. Submitted
-- grades live in `reviews`, which is untouched — a reset loses assignments, not
-- scores.

begin;

create or replace function reset_pnm_groups(p_cycle uuid, p_stage stage)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  removed_n integer := 0;
begin
  if not current_role_is('admin') then
    raise exception 'only admins can reset PNM groups';
  end if;

  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups only exist for coffee_chat or group_showcase';
  end if;

  delete from review_assignments ra
  using applications a
  where ra.application_id = a.id
    and a.cycle_id = p_cycle
    and ra.stage = p_stage;

  with deleted as (
    delete from pnm_groups
    where cycle_id = p_cycle and stage = p_stage
    returning 1
  )
  select count(*) into removed_n from deleted;

  return jsonb_build_object('groups_removed', removed_n);
end;
$$;

grant execute on function reset_pnm_groups(uuid, stage) to authenticated;

commit;

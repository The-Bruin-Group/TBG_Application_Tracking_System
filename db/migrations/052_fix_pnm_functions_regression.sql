-- ---------------------------------------------------------------------------
-- 052 · Fix PNM function regression introduced by 049
--
-- Migration 049 ("round phases") added phase-guard checks to
-- generate_pnm_groups and claim_pnm_group_reviews, but it was authored against
-- stale copies of those functions and so reverted improvements from 023/024
-- (configurable size + balanced partitioning) and 026 (host-presence move):
--
--   1. generate_pnm_groups: 049 defined a 2-arg (p_cycle, p_stage) version with
--      a hard-coded group size of 5 and no balanced partitioning. Because its
--      signature differs from the 3-arg (p_cycle, p_stage, p_size) version from
--      024, `create or replace` did NOT replace it — it created a SECOND
--      overload. A DB that ran 049 now has both, and a 2-arg call silently hits
--      the regressed version.
--   2. claim_pnm_group_reviews: 049's single-arg version dropped the block from
--      026 that moves a reviewer's active host presence off any group they were
--      previously hosting for the same cycle+stage, so a member claiming a new
--      group could remain listed as host on their old one.
--
-- This migration restores the newer bodies (024 + 026) WITH 049's phase guards,
-- and drops the stray 2-arg overload so only the canonical 3-arg signature
-- remains.
-- ---------------------------------------------------------------------------

begin;

-- Drop the stray 2-arg overload 049 created alongside the canonical 3-arg one.
-- (Safe if it never got created — IF EXISTS.)
drop function if exists generate_pnm_groups(uuid, stage);

-- Canonical generate_pnm_groups: 024's configurable-size balanced partitioning
-- plus 049's setup-phase guard.
create or replace function generate_pnm_groups(
  p_cycle uuid,
  p_stage stage,
  p_size integer default 5
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  freshman_ids uuid[] := '{}';
  sophomore_ids uuid[] := '{}';
  batch uuid[];
  group_id uuid;
  group_n integer := 0;
  created_n integer := 0;
  assigned_n integer := 0;
  label_prefix text;

  n_fresh integer;
  g_fresh integer;
  base_fresh integer;
  extra_fresh integer;
  take_fresh integer;
  i integer;

  n_soph integer;
  g_soph integer;
  base_soph integer;
  extra_soph integer;
  take_soph integer;
  v_phase round_phase;
begin
  if not current_role_is('admin') then
    raise exception 'only admins can generate PNM groups';
  end if;

  select current_phase into v_phase from cycles where id = p_cycle;

  if v_phase is distinct from 'setup' then
    raise exception 'groups can only be generated during the setup phase' using errcode = 'P0001';
  end if;

  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups can only be generated for coffee_chat or group_showcase';
  end if;

  if p_size < 2 or p_size > 12 then
    raise exception 'group size must be between 2 and 12, got %', p_size;
  end if;

  if exists (select 1 from pnm_groups where cycle_id = p_cycle and stage = p_stage) then
    raise exception 'groups already exist for this cycle and stage';
  end if;

  label_prefix := case
    when p_stage = 'coffee_chat' then 'Coffee Chat Group '
    else 'Group Showcase Group '
  end;

  select coalesce(array_agg(id order by random()), '{}')
    into freshman_ids
  from applications
  where cycle_id = p_cycle
    and stage = p_stage
    and status <> 'withdrawn'
    and pool = 'freshman';

  select coalesce(array_agg(id order by random()), '{}')
    into sophomore_ids
  from applications
  where cycle_id = p_cycle
    and stage = p_stage
    and status <> 'withdrawn'
    and pool = 'sophomore_plus';

  -- 1. Balanced partitioning for pure Freshman groups
  n_fresh := coalesce(array_length(freshman_ids, 1), 0);
  if n_fresh > 0 then
    g_fresh := greatest(1, round(n_fresh::numeric / p_size::numeric)::integer);
    base_fresh := n_fresh / g_fresh;
    extra_fresh := n_fresh % g_fresh;

    for i in 1..g_fresh loop
      take_fresh := case when i <= extra_fresh then base_fresh + 1 else base_fresh end;
      batch := freshman_ids[1:take_fresh];
      freshman_ids := freshman_ids[take_fresh + 1:coalesce(array_length(freshman_ids, 1), 0)];
      group_n := group_n + 1;

      insert into pnm_groups (cycle_id, stage, label, pool, capacity)
      values (p_cycle, p_stage, label_prefix || group_n, 'freshman', greatest(p_size, take_fresh))
      returning id into group_id;

      insert into pnm_group_members (group_id, stage, application_id)
      select group_id, p_stage, unnest(batch);

      created_n := created_n + 1;
      assigned_n := assigned_n + coalesce(array_length(batch, 1), 0);
    end loop;
  end if;

  -- 2. Balanced partitioning for pure Sophomore+ groups
  n_soph := coalesce(array_length(sophomore_ids, 1), 0);
  if n_soph > 0 then
    g_soph := greatest(1, round(n_soph::numeric / p_size::numeric)::integer);
    base_soph := n_soph / g_soph;
    extra_soph := n_soph % g_soph;

    for i in 1..g_soph loop
      take_soph := case when i <= extra_soph then base_soph + 1 else base_soph end;
      batch := sophomore_ids[1:take_soph];
      sophomore_ids := sophomore_ids[take_soph + 1:coalesce(array_length(sophomore_ids, 1), 0)];
      group_n := group_n + 1;

      insert into pnm_groups (cycle_id, stage, label, pool, capacity)
      values (p_cycle, p_stage, label_prefix || group_n, 'sophomore_plus', greatest(p_size, take_soph))
      returning id into group_id;

      insert into pnm_group_members (group_id, stage, application_id)
      select group_id, p_stage, unnest(batch);

      created_n := created_n + 1;
      assigned_n := assigned_n + coalesce(array_length(batch, 1), 0);
    end loop;
  end if;

  return jsonb_build_object(
    'groups_created', created_n,
    'applicants_assigned', assigned_n
  );
end;
$$;
grant execute on function generate_pnm_groups(uuid, stage, integer) to authenticated;

-- Canonical claim_pnm_group_reviews: 026's host-presence move plus 049's
-- setup/grading phase guard.
create or replace function claim_pnm_group_reviews(p_group uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  group_stage stage;
  group_cycle uuid;
  v_phase round_phase;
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

  select current_phase into v_phase from cycles where id = group_cycle;

  if v_phase not in ('setup', 'grading') then
    raise exception 'groups can only be claimed during the setup or grading phases' using errcode = 'P0001';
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
grant execute on function claim_pnm_group_reviews(uuid) to authenticated;

commit;

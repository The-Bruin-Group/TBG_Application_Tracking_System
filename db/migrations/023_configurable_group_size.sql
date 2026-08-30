-- 023 — Configurable PNM group size
--
-- Group size was hard-coded to 5 inside generate_pnm_groups. Admins want to
-- pick it per generation (a small round wants smaller groups; a big one, larger),
-- so the function takes a p_size argument, defaulting to 5 to keep every existing
-- call working. Capacity is still stored per group, so check_group_capacity()
-- keeps enforcing whatever size a round was drawn at.
--
-- Adding an argument changes the function's identity, so the old two-argument
-- version is dropped first; that also drops its grant, which the new signature
-- re-adds.

begin;

drop function if exists generate_pnm_groups(uuid, stage);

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
  mixed_ids uuid[] := '{}';
  batch uuid[];
  group_id uuid;
  group_n integer := 0;
  created_n integer := 0;
  assigned_n integer := 0;
  label_prefix text;
begin
  if not current_role_is('admin') then
    raise exception 'only admins can generate PNM groups';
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

  while coalesce(array_length(freshman_ids, 1), 0) >= p_size loop
    batch := freshman_ids[1:p_size];
    freshman_ids := freshman_ids[p_size + 1:coalesce(array_length(freshman_ids, 1), 0)];
    group_n := group_n + 1;

    insert into pnm_groups (cycle_id, stage, label, pool, capacity)
    values (p_cycle, p_stage, label_prefix || group_n, 'freshman', p_size)
    returning id into group_id;

    insert into pnm_group_members (group_id, stage, application_id)
    select group_id, p_stage, unnest(batch);

    created_n := created_n + 1;
    assigned_n := assigned_n + coalesce(array_length(batch, 1), 0);
  end loop;

  while coalesce(array_length(sophomore_ids, 1), 0) >= p_size loop
    batch := sophomore_ids[1:p_size];
    sophomore_ids := sophomore_ids[p_size + 1:coalesce(array_length(sophomore_ids, 1), 0)];
    group_n := group_n + 1;

    insert into pnm_groups (cycle_id, stage, label, pool, capacity)
    values (p_cycle, p_stage, label_prefix || group_n, 'sophomore_plus', p_size)
    returning id into group_id;

    insert into pnm_group_members (group_id, stage, application_id)
    select group_id, p_stage, unnest(batch);

    created_n := created_n + 1;
    assigned_n := assigned_n + coalesce(array_length(batch, 1), 0);
  end loop;

  mixed_ids := coalesce(freshman_ids, '{}') || coalesce(sophomore_ids, '{}');

  while coalesce(array_length(mixed_ids, 1), 0) > 0 loop
    batch := mixed_ids[1:p_size];
    mixed_ids := mixed_ids[p_size + 1:coalesce(array_length(mixed_ids, 1), 0)];
    group_n := group_n + 1;

    insert into pnm_groups (cycle_id, stage, label, pool, capacity)
    values (
      p_cycle,
      p_stage,
      label_prefix || group_n,
      case
        when exists (
          select 1
          from applications
          where id = any(batch) and pool = 'freshman'
        ) and exists (
          select 1
          from applications
          where id = any(batch) and pool = 'sophomore_plus'
        ) then 'mixed'::group_pool
        when exists (
          select 1
          from applications
          where id = any(batch) and pool = 'freshman'
        ) then 'freshman'::group_pool
        else 'sophomore_plus'::group_pool
      end,
      p_size
    )
    returning id into group_id;

    insert into pnm_group_members (group_id, stage, application_id)
    select group_id, p_stage, unnest(batch);

    created_n := created_n + 1;
    assigned_n := assigned_n + coalesce(array_length(batch, 1), 0);
  end loop;

  return jsonb_build_object(
    'groups_created', created_n,
    'applicants_assigned', assigned_n
  );
end;
$$;

grant execute on function generate_pnm_groups(uuid, stage, integer) to authenticated;

commit;

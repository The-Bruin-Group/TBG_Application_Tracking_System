begin;

-- Create round_phase enum
create type round_phase as enum ('setup', 'grading', 'deliberation', 'closed');

-- Add current_phase to cycles
alter table cycles add column current_phase round_phase not null default 'setup';

-- Update existing inactive cycles to 'closed'
update cycles set current_phase = 'closed' where not is_active;
-- Update active cycle to 'setup'
update cycles set current_phase = 'setup' where is_active;

-- Trigger to protect review edits
create or replace function protect_review_phase() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_phase round_phase;
begin
  if current_role_is('admin') then return coalesce(new, old); end if;

  select current_phase into v_phase
  from cycles c
  join applications a on a.cycle_id = c.id
  where a.id = coalesce(new.application_id, old.application_id);

  if v_phase is distinct from 'grading' then
    raise exception 'reviews can only be edited during the grading phase' using errcode = 'P0001';
  end if;

  return coalesce(new, old);
end;
$$;

create trigger protect_review_phase_trg
  before insert or update on reviews
  for each row execute function protect_review_phase();

create trigger protect_pairwise_phase_trg
  before insert or update on pairwise_comparisons
  for each row execute function protect_review_phase();

-- Update claim_pnm_group_reviews to check phase
create or replace function claim_pnm_group_reviews(p_group uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  group_stage stage;
  group_cycle_id uuid;
  v_phase round_phase;
  assigned_n integer;
begin
  if not is_staff() then
    raise exception 'only staff can claim PNM groups';
  end if;

  select stage, cycle_id into group_stage, group_cycle_id
  from pnm_groups
  where id = p_group;

  if group_stage is null then
    raise exception 'group not found';
  end if;

  select current_phase into v_phase from cycles where id = group_cycle_id;

  if v_phase not in ('setup', 'grading') then
    raise exception 'groups can only be claimed during the setup or grading phases' using errcode = 'P0001';
  end if;

  insert into pnm_group_hosts (group_id, member_id)
  values (p_group, auth.uid())
  on conflict do nothing;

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

-- Update generate_pnm_groups to check phase
create or replace function generate_pnm_groups(p_cycle uuid, p_stage stage)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_phase round_phase;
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

  select current_phase into v_phase from cycles where id = p_cycle;
  
  if v_phase is distinct from 'setup' then
    raise exception 'groups can only be generated during the setup phase' using errcode = 'P0001';
  end if;

  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups can only be generated for coffee_chat or group_showcase';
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

  while coalesce(array_length(freshman_ids, 1), 0) >= 5 loop
    batch := freshman_ids[1:5];
    freshman_ids := freshman_ids[6:coalesce(array_length(freshman_ids, 1), 0)];
    group_n := group_n + 1;

    insert into pnm_groups (cycle_id, stage, label, pool, capacity)
    values (p_cycle, p_stage, label_prefix || group_n, 'freshman', 5)
    returning id into group_id;

    insert into pnm_group_members (group_id, stage, application_id)
    select group_id, p_stage, unnest(batch);

    created_n := created_n + 1;
    assigned_n := assigned_n + coalesce(array_length(batch, 1), 0);
  end loop;

  while coalesce(array_length(sophomore_ids, 1), 0) >= 5 loop
    batch := sophomore_ids[1:5];
    sophomore_ids := sophomore_ids[6:coalesce(array_length(sophomore_ids, 1), 0)];
    group_n := group_n + 1;

    insert into pnm_groups (cycle_id, stage, label, pool, capacity)
    values (p_cycle, p_stage, label_prefix || group_n, 'sophomore_plus', 5)
    returning id into group_id;

    insert into pnm_group_members (group_id, stage, application_id)
    select group_id, p_stage, unnest(batch);

    created_n := created_n + 1;
    assigned_n := assigned_n + coalesce(array_length(batch, 1), 0);
  end loop;

  mixed_ids := coalesce(freshman_ids, '{}') || coalesce(sophomore_ids, '{}');

  while coalesce(array_length(mixed_ids, 1), 0) > 0 loop
    batch := mixed_ids[1:5];
    mixed_ids := mixed_ids[6:coalesce(array_length(mixed_ids, 1), 0)];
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
      5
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
grant execute on function generate_pnm_groups(uuid, stage) to authenticated;

-- Add a trigger to reset phase when stage changes
create or replace function reset_phase_on_stage_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.current_stage is distinct from old.current_stage then
    new.current_phase := 'setup';
  end if;
  return new;
end;
$$;

create trigger reset_phase_on_stage_change_trg
  before update on cycles
  for each row execute function reset_phase_on_stage_change();

commit;

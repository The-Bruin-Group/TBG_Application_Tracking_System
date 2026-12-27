-- ===========================================================================
-- Generate a chosen number of groups instead of a target group size.
--
-- A new function rather than a change to generate_pnm_groups: this runs before
-- the new Worker is live, and Regenerate deletes the groups before it draws, so
-- the running Worker must still find the function it calls. Drop
-- generate_pnm_groups in a later migration, once nothing calls it.
-- ===========================================================================

begin;

create function draw_pnm_groups(
  p_cycle uuid,
  p_stage stage,
  p_groups integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_phase round_phase;
  v_prefix text;
  v_label_n integer;
  v_fresh integer;
  v_soph integer;
  v_fresh_min integer;
  v_fresh_max integer;
  v_soph_min integer;
  v_soph_max integer;
  v_groups integer;
  v_fresh_groups integer;
  v_pool applicant_pool;
  v_pool_groups integer;
  v_ids uuid[];
  v_take integer;
  v_from integer;
  v_group uuid;
begin
  -- The lock keeps a group being made by hand from taking the same label.
  select current_phase into v_phase from cycles where id = p_cycle for update;

  if v_phase is distinct from 'setup' then
    raise exception 'groups can only be generated during the setup phase' using errcode = 'P0001';
  end if;

  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups can only be generated for coffee_chat or group_showcase';
  end if;

  v_prefix := case
    when p_stage = 'coffee_chat' then 'Coffee Chat Group '
    else 'Group Showcase Group '
  end;

  -- Number on from the groups already there.
  select coalesce(max(substring(label from '\d+$')::integer), 0) into v_label_n
  from pnm_groups
  where cycle_id = p_cycle and stage = p_stage and label like v_prefix || '%';

  select count(*) filter (where pool = 'freshman'), count(*) filter (where pool = 'sophomore_plus')
    into v_fresh, v_soph
  from applications a
  where cycle_id = p_cycle
    and stage = p_stage
    and status not in ('withdrawn', 'rejected')
    and not exists (
      select 1 from pnm_group_members m where m.application_id = a.id and m.stage = p_stage
    );

  if v_fresh + v_soph = 0 then
    if exists (select 1 from pnm_groups where cycle_id = p_cycle and stage = p_stage) then
      raise exception 'everyone in this round is already in a group' using errcode = 'P0001';
    end if;
    return jsonb_build_object('groups_created', 0, 'applicants_assigned', 0);
  end if;

  -- Mirrored by planGroups in the client, which previews the split.
  v_fresh_min := ceil(v_fresh / 12.0);
  v_fresh_max := greatest(v_fresh_min, v_fresh / 2);
  v_soph_min := ceil(v_soph / 12.0);
  v_soph_max := greatest(v_soph_min, v_soph / 2);
  v_groups := coalesce(p_groups,
    case when v_fresh > 0 then greatest(1, round(v_fresh / 5.0)::integer) else 0 end
    + case when v_soph > 0 then greatest(1, round(v_soph / 5.0)::integer) else 0 end);
  v_groups := least(greatest(v_groups, v_fresh_min + v_soph_min), v_fresh_max + v_soph_max);
  v_fresh_groups := round(v_groups::numeric * v_fresh / (v_fresh + v_soph));
  v_fresh_groups := least(
    greatest(v_fresh_groups, v_fresh_min, v_groups - v_soph_max),
    v_fresh_max,
    v_groups - v_soph_min
  );

  foreach v_pool in array array['freshman', 'sophomore_plus']::applicant_pool[] loop
    v_pool_groups := case when v_pool = 'freshman' then v_fresh_groups else v_groups - v_fresh_groups end;

    select coalesce(array_agg(id order by random()), '{}') into v_ids
    from applications a
    where cycle_id = p_cycle
      and stage = p_stage
      and status not in ('withdrawn', 'rejected')
      and pool = v_pool
      and not exists (
        select 1 from pnm_group_members m where m.application_id = a.id and m.stage = p_stage
      );

    v_from := 1;
    for i in 1..v_pool_groups loop
      v_take := cardinality(v_ids) / v_pool_groups
        + case when i <= cardinality(v_ids) % v_pool_groups then 1 else 0 end;
      v_label_n := v_label_n + 1;

      insert into pnm_groups (cycle_id, stage, label, pool, capacity)
      values (p_cycle, p_stage, v_prefix || v_label_n, v_pool::text::group_pool, greatest(5, v_take))
      returning id into v_group;

      insert into pnm_group_members (group_id, stage, application_id)
      select v_group, p_stage, unnest(v_ids[v_from:v_from + v_take - 1]);

      v_from := v_from + v_take;
    end loop;
  end loop;

  return jsonb_build_object('groups_created', v_groups, 'applicants_assigned', v_fresh + v_soph);
end;
$$;

revoke all on function draw_pnm_groups(uuid, stage, integer) from public, anon, authenticated;
grant execute on function draw_pnm_groups(uuid, stage, integer) to service_role;

commit;

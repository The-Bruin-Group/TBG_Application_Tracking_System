-- ===========================================================================
-- Notes about a showcase group as a whole.
--
-- One note per grader per group. Regenerating or deleting a group with notes is
-- refused unless the admin has agreed to delete them too.
-- ===========================================================================

begin;

-- What each grader wrote about a showcase group as a whole. One note per grader
-- per group, only ever written by its author; clearing it deletes the row. Only
-- the Worker reads or writes it, and who may do what is server/src/data/groupNotes.ts.
create table pnm_group_notes (
  group_id   uuid not null references pnm_groups(id) on delete cascade,
  author_id  uuid not null references users(id) on delete restrict,
  notes      text not null check (notes <> ''),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (group_id, author_id)
);

create index pnm_group_notes_author_idx on pnm_group_notes (author_id);

create trigger pnm_group_notes_updated_at before update on pnm_group_notes
  for each row execute function set_updated_at();

revoke all on table pnm_group_notes from public, anon, authenticated;
alter table pnm_group_notes enable row level security;

comment on table pnm_group_notes is
  'One grader''s note on a whole showcase group. Written only by the Worker.';

drop function reset_pnm_groups(uuid, stage);
create function reset_pnm_groups(p_cycle uuid, p_stage stage, p_delete_notes boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  removed_n integer := 0;
  v_notes   integer;
begin

  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups only exist for coffee_chat or group_showcase';
  end if;

  -- Group notes go with their groups, so the admin has to say so. The lock holds
  -- off a note being written between this check and the delete.
  perform 1 from pnm_groups where cycle_id = p_cycle and stage = p_stage order by id for update;
  select count(*) into v_notes
    from pnm_group_notes n join pnm_groups g on g.id = n.group_id
   where g.cycle_id = p_cycle and g.stage = p_stage;
  if v_notes > 0 and not p_delete_notes then
    raise exception 'These groups have % group note%, which would be deleted with them.',
      v_notes, case when v_notes = 1 then '' else 's' end using errcode = 'PT409';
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

drop function delete_pnm_group_for_actor(uuid, uuid);
create function delete_pnm_group_for_actor(p_group uuid, p_actor uuid, p_delete_notes boolean default false)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_label text;
  v_stage stage;
  v_id    uuid;
  v_notes integer;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'delete_pnm_group_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  select label, stage into v_label, v_stage
  from pnm_groups where id = p_group
  for update;
  if not found then
    return false;
  end if;

  if exists (
    select 1 from pnm_group_members m
      join applications a on a.id = m.application_id
     where m.group_id = p_group and a.status not in ('withdrawn', 'rejected')
  ) then
    raise exception 'move everyone out of this group before deleting it' using errcode = 'P0001';
  end if;

  select count(*) into v_notes from pnm_group_notes where group_id = p_group;
  if v_notes > 0 and not p_delete_notes then
    raise exception 'This group has % group note%, which would be deleted with it.',
      v_notes, case when v_notes = 1 then '' else 's' end using errcode = 'PT409';
  end if;

  for v_id in select application_id from pnm_group_members where group_id = p_group loop
    perform reconcile_pnm_group_assignments(v_id, p_group, null, v_stage);
    insert into application_events (application_id, actor_id, note)
    values (v_id, p_actor, format('Removed from %s (%s) - group deleted', v_label, v_stage));
  end loop;

  delete from pnm_groups where id = p_group;
  return true;
end;
$$;

revoke all on function reset_pnm_groups(uuid, stage, boolean) from public, anon, authenticated;
grant execute on function reset_pnm_groups(uuid, stage, boolean) to service_role;
revoke all on function delete_pnm_group_for_actor(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function delete_pnm_group_for_actor(uuid, uuid, boolean) to service_role;

commit;

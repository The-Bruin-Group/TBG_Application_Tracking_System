-- ===========================================================================
-- Candidate moves check what they were meant for.
--
-- Advancing moved a candidate on from wherever they were by then, so a second
-- click, or a second admin, sent them past a round. An advance now names the
-- round it is from and skips anyone no longer in it. Advancing, accepting and
-- rejecting skip withdrawn candidates; a reset brings one back only once the
-- admin has confirmed it.
--
-- The Worker running when this is applied keeps working: the new parameters
-- have defaults. The old signatures are dropped rather than kept beside the
-- new ones, because PostgREST could not tell which of the two a call meant.
-- ===========================================================================

begin;

drop function batch_advance_candidates_for_actor(uuid[], stage, uuid);
drop function reset_candidate_stage_status_for_actor(uuid, stage, uuid);
drop function apply_candidate_transition(uuid[], stage, application_status, text, uuid);

create or replace function apply_candidate_transition(
  p_app_ids           uuid[],
  p_target_stage      stage,
  p_status            application_status,
  p_note              text,
  p_actor             uuid,
  p_from_stage        stage,
  p_restore_withdrawn boolean
)
returns integer
-- INVOKER: reached through the definer entry points it runs as the table owner;
-- called directly by a client it runs with that client's own rights.
language plpgsql security invoker set search_path = public as $$
declare
  v_actor   uuid    := p_actor;
  v_target  stage   := cohort_stage(p_target_stage);
  v_from    stage   := cohort_stage(p_from_stage);
  v_decided boolean := p_status in ('accepted', 'rejected');
  v_count   integer;
begin
  if p_app_ids is null or array_length(p_app_ids, 1) is null then
    return 0;
  end if;

  -- `prev` locks each row before reading it, so when two admins act at once the
  -- second waits, then sees what the first one did. Read from the statement's
  -- snapshot instead, it would check, and record, the round from before that.
  -- It carries the old stage/status into application_events, while `a.*` in
  -- RETURNING carries the new. The order stops overlapping batches deadlocking.
  with prev as (
    select id, stage, status
    from applications
    where id = any(p_app_ids)
      and (v_from is null or stage = v_from)
      and (status <> 'withdrawn' or p_status = 'withdrawn' or p_restore_withdrawn)
    order by id
    for update
  ),
  moved as (
    update applications a
    set stage = case
                  when v_target is not null                        then v_target
                  when v_decided and prev.stage = 'group_showcase' then 'decision'::stage
                  else prev.stage
                end,
        status     = p_status,
        updated_at = now()
    from prev
    where prev.id = a.id
    returning a.id        as application_id,
              prev.stage  as from_stage,
              prev.status as from_status,
              a.stage     as to_stage,
              a.status    as to_status
  )
  insert into application_events (
    application_id, actor_id, from_stage, to_stage, from_status, to_status, note
  )
  select application_id, v_actor, from_stage, to_stage, from_status, to_status, p_note
  from moved;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function apply_candidate_transition(uuid[], stage, application_status, text, uuid, stage, boolean)
  from public, anon, authenticated, service_role;

comment on function apply_candidate_transition(uuid[], stage, application_status, text, uuid, stage, boolean) is
  'Internal core shared by the candidate-transition entry points; records p_actor in application_events. Not granted to any client role.';


-- Moves only the candidates still in p_from_stage, the round the admin was
-- looking at, and returns how many that was. Null moves them from any round.
create or replace function batch_advance_candidates_for_actor(
  p_app_ids      uuid[],
  p_target_stage stage,
  p_actor        uuid,
  p_from_stage   stage default null
)
returns integer
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'batch_advance_candidates_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  return apply_candidate_transition(
    p_app_ids,
    p_target_stage,
    'in_progress',
    'Deliberation RPC: batch advanced to ' || cohort_stage(p_target_stage)::text,
    p_actor,
    p_from_stage,
    false
  );
end;
$$;

revoke all on function batch_advance_candidates_for_actor(uuid[], stage, uuid, stage) from public, anon, authenticated;
grant execute on function batch_advance_candidates_for_actor(uuid[], stage, uuid, stage) to service_role;


create or replace function batch_set_candidate_status_for_actor(
  p_app_ids uuid[],
  p_status  application_status,
  p_note    text,
  p_actor   uuid
)
returns integer
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'batch_set_candidate_status_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  return apply_candidate_transition(
    p_app_ids,
    null,
    p_status,
    coalesce(p_note, 'Deliberation RPC: status set to ' || p_status::text),
    p_actor,
    null,
    false
  );
end;
$$;

revoke all on function batch_set_candidate_status_for_actor(uuid[], application_status, text, uuid) from public, anon, authenticated;
grant execute on function batch_set_candidate_status_for_actor(uuid[], application_status, text, uuid) to service_role;


-- The one way back for a withdrawn candidate, and only once the admin has
-- confirmed it: without p_restore_withdrawn it is refused as PT409.
create or replace function reset_candidate_stage_status_for_actor(
  p_app_id            uuid,
  p_stage             stage,
  p_actor             uuid,
  p_restore_withdrawn boolean default false
)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'reset_candidate_stage_status_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  if apply_candidate_transition(
    array[p_app_id],
    p_stage,
    'in_progress',
    'Deliberation RPC: reset to ' || cohort_stage(p_stage)::text || ' in_progress',
    p_actor,
    null,
    p_restore_withdrawn
  ) > 0 then
    return true;
  end if;

  if exists (select 1 from applications where id = p_app_id and status = 'withdrawn') then
    raise exception 'This candidate has withdrawn.' using errcode = 'PT409';
  end if;

  -- The id matched no application.
  return false;
end;
$$;

revoke all on function reset_candidate_stage_status_for_actor(uuid, stage, uuid, boolean) from public, anon, authenticated;
grant execute on function reset_candidate_stage_status_for_actor(uuid, stage, uuid, boolean) to service_role;

commit;

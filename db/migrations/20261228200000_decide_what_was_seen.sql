-- ===========================================================================
-- A decision applies only to what the admin's screen showed.
--
-- Rejecting or resetting someone from an out-of-date tab replaced whatever
-- another admin had just decided, without a word. And rejecting someone already
-- advanced out of coffee chat recorded them as cut in the showcase.
--
-- The new arguments default to null, so the Worker already running keeps working
-- until the new one is live. Adding an argument makes a new function, so the old
-- ones are dropped.
-- ===========================================================================

begin;

drop function if exists batch_advance_candidates_for_actor(uuid[], stage, uuid, stage);
drop function if exists batch_set_candidate_status_for_actor(uuid[], application_status, text, uuid);
drop function if exists reset_candidate_stage_status_for_actor(uuid, stage, uuid, boolean);
drop function if exists apply_candidate_transition(uuid[], stage, application_status, text, uuid, stage, boolean);

-- `p_round` is the round being decided. Someone already moved past it is put
-- back in it first, so changing an advance to a rejection cuts them in the round
-- the admin is deciding and not in the one after.
--
-- Three kinds of row are left alone, and so left out of the returned count:
-- one no longer in `p_from_stage`, when that is given, because someone else
-- has already moved it; one that is not as the admin's screen showed it, when
-- `p_seen` is given ({"<id>": "<stage>/<status>"}); and a withdrawn one, unless
-- `p_restore_withdrawn`.
create or replace function apply_candidate_transition(
  p_app_ids           uuid[],
  p_target_stage      stage,
  p_status            application_status,
  p_note              text,
  p_actor             uuid,
  p_from_stage        stage,
  p_restore_withdrawn boolean,
  p_seen              jsonb,
  p_round             stage
)
returns integer
-- INVOKER: reached through the definer entry points it runs as the table owner;
-- called directly by a client it runs with that client's own rights.
language plpgsql security invoker set search_path = public as $$
declare
  v_actor   uuid    := p_actor;
  v_target  stage   := cohort_stage(p_target_stage);
  v_from    stage   := cohort_stage(p_from_stage);
  v_round   stage   := cohort_stage(p_round);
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
    select id, stage, status, least(stage, v_round) as decided_in
    from applications
    where id = any(p_app_ids)
      and (v_from is null or stage = v_from)
      and (status <> 'withdrawn' or p_status = 'withdrawn' or p_restore_withdrawn)
      and (p_seen is null
           or p_seen ->> id::text = stage::text || '/' || status::text
           or (status = 'withdrawn' and p_restore_withdrawn))
    order by id
    for update
  ),
  moved as (
    update applications a
    set stage = case
                  when v_target is not null                             then v_target
                  when v_decided and prev.decided_in = 'group_showcase' then 'decision'::stage
                  when v_decided                                        then prev.decided_in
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

revoke all on function apply_candidate_transition(uuid[], stage, application_status, text, uuid, stage, boolean, jsonb, stage)
  from public, anon, authenticated, service_role;

comment on function apply_candidate_transition(uuid[], stage, application_status, text, uuid, stage, boolean, jsonb, stage) is
  'Internal core shared by the candidate-transition entry points; records p_actor in application_events. Not granted to any client role.';


-- Moves only the candidates still in p_from_stage, the round the admin was
-- looking at, and returns how many that was. Null moves them from any round.
create or replace function batch_advance_candidates_for_actor(
  p_app_ids      uuid[],
  p_target_stage stage,
  p_actor        uuid,
  p_from_stage   stage default null,
  p_seen         jsonb default null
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
    false,
    p_seen,
    null
  );
end;
$$;

revoke all on function batch_advance_candidates_for_actor(uuid[], stage, uuid, stage, jsonb) from public, anon, authenticated;
grant execute on function batch_advance_candidates_for_actor(uuid[], stage, uuid, stage, jsonb) to service_role;


create or replace function batch_set_candidate_status_for_actor(
  p_app_ids uuid[],
  p_status  application_status,
  p_note    text,
  p_actor   uuid,
  p_seen    jsonb default null,
  p_round   stage default null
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
    false,
    p_seen,
    p_round
  );
end;
$$;

revoke all on function batch_set_candidate_status_for_actor(uuid[], application_status, text, uuid, jsonb, stage) from public, anon, authenticated;
grant execute on function batch_set_candidate_status_for_actor(uuid[], application_status, text, uuid, jsonb, stage) to service_role;


-- The one way back for a withdrawn candidate, and only once the admin has
-- confirmed it: without p_restore_withdrawn it is refused as PT409.
create or replace function reset_candidate_stage_status_for_actor(
  p_app_id            uuid,
  p_stage             stage,
  p_actor             uuid,
  p_restore_withdrawn boolean default false,
  p_seen              jsonb default null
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
    p_restore_withdrawn,
    p_seen,
    null
  ) > 0 then
    return true;
  end if;

  if exists (select 1 from applications where id = p_app_id and status = 'withdrawn') then
    raise exception 'This candidate has withdrawn.' using errcode = 'PT409';
  end if;

  -- The id matched no application, or one that is not as p_seen has it.
  return false;
end;
$$;

revoke all on function reset_candidate_stage_status_for_actor(uuid, stage, uuid, boolean, jsonb) from public, anon, authenticated;
grant execute on function reset_candidate_stage_status_for_actor(uuid, stage, uuid, boolean, jsonb) to service_role;


-- Unchanged, but for the two arguments its call to the core now passes.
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
    p_actor, null, false, null, null);
end;
$$;

notify pgrst, 'reload schema';

commit;

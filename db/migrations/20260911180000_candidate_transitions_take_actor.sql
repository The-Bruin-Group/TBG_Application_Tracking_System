-- Candidate transitions record the actor explicitly.
--
-- apply_candidate_transition — the core behind batch_advance_candidates,
-- batch_set_candidate_status and reset_candidate_stage_status — wrote
-- auth.uid() into application_events. Under the Worker's service key that is
-- empty, so every advance and decision would be recorded with no actor.
--
-- The core gains p_actor and becomes SECURITY INVOKER (it is revoked from every
-- client role; called directly it would run with the caller's own rights). The
-- three existing functions keep their signatures and pass auth.uid(), so the
-- running Worker works through a deploy; stage 3 drops them. New *_for_actor
-- entry points, service-role only by grant and in the body, pass the actor the
-- Worker supplies after checking they are an admin.
--
-- db/schema.sql carries the same definitions.

begin;

-- The three candidate-transition RPCs share one core (migration 055), which
-- also records who made each change in application_events. The actor is a
-- parameter (migration 20260911180000): under the Worker's service key
-- auth.uid() is empty, and every advance and decision would lose its actor.
--
-- Internal, and revoked from every client role — including the service role —
-- so it is reachable only through the entry points below:
--   batch_advance_candidates / batch_set_candidate_status /
--   reset_candidate_stage_status      the caller (auth.uid()), admin check;
--                                     kept until the old Worker is retired
--   *_for_actor                       the Worker, service key only, after
--                                     checking the actor is an admin
--
-- `p_target_stage` null means "leave each row where it is", which is what
-- batch_set_candidate_status needs: a decided candidate sitting at
-- group_showcase moves to 'decision', everyone else stays put. A non-null target
-- is applied to every row, mapped through cohort_stage() so that 'final_round'
-- lands on the 'group_showcase' cohort.
create or replace function apply_candidate_transition(
  p_app_ids      uuid[],
  p_target_stage stage,
  p_status       application_status,
  p_note         text,
  p_actor        uuid
)
returns integer
-- INVOKER: reached through the definer entry points it runs as the table owner;
-- called directly by a client it runs with that client's own rights.
language plpgsql security invoker set search_path = public as $$
declare
  v_actor   uuid    := p_actor;
  v_target  stage   := cohort_stage(p_target_stage);
  v_decided boolean := p_status in ('accepted', 'rejected');
  v_count   integer;
begin
  if p_app_ids is null or array_length(p_app_ids, 1) is null then
    return 0;
  end if;

  -- The self-join reads `prev` from the statement snapshot, so it carries the
  -- pre-update stage/status into application_events while `a.*` in RETURNING
  -- carries the post-update values.
  with moved as (
    update applications a
    set stage = case
                  when v_target is not null                        then v_target
                  when v_decided and prev.stage = 'group_showcase' then 'decision'::stage
                  else prev.stage
                end,
        status     = p_status,
        updated_at = now()
    from applications prev
    where prev.id = a.id
      and a.id = any(p_app_ids)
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

revoke all on function apply_candidate_transition(uuid[], stage, application_status, text, uuid)
  from public, anon, authenticated, service_role;

comment on function apply_candidate_transition(uuid[], stage, application_status, text, uuid) is
  'Internal core shared by the candidate-transition entry points; records p_actor in application_events. Not granted to any client role.';


create or replace function batch_advance_candidates(
  p_app_ids      uuid[],
  p_target_stage stage
)
returns integer
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') then
    raise exception 'only administrators can batch advance candidates'
      using errcode = '42501';
  end if;

  return apply_candidate_transition(
    p_app_ids,
    p_target_stage,
    'in_progress',
    'Deliberation RPC: batch advanced to ' || cohort_stage(p_target_stage)::text,
    auth.uid()
  );
end;
$$;

revoke all on function batch_advance_candidates(uuid[], stage) from public, anon;
grant execute on function batch_advance_candidates(uuid[], stage) to authenticated;

create or replace function batch_advance_candidates_for_actor(
  p_app_ids      uuid[],
  p_target_stage stage,
  p_actor        uuid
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
    p_actor
  );
end;
$$;

revoke all on function batch_advance_candidates_for_actor(uuid[], stage, uuid) from public, anon, authenticated;
grant execute on function batch_advance_candidates_for_actor(uuid[], stage, uuid) to service_role;


create or replace function batch_set_candidate_status(
  p_app_ids uuid[],
  p_status  application_status,
  p_note    text default null
)
returns integer
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') then
    raise exception 'only administrators can modify candidate status in batch'
      using errcode = '42501';
  end if;

  return apply_candidate_transition(
    p_app_ids,
    null,
    p_status,
    coalesce(p_note, 'Deliberation RPC: status set to ' || p_status::text),
    auth.uid()
  );
end;
$$;

revoke all on function batch_set_candidate_status(uuid[], application_status, text) from public, anon;
grant execute on function batch_set_candidate_status(uuid[], application_status, text) to authenticated;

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
    p_actor
  );
end;
$$;

revoke all on function batch_set_candidate_status_for_actor(uuid[], application_status, text, uuid) from public, anon, authenticated;
grant execute on function batch_set_candidate_status_for_actor(uuid[], application_status, text, uuid) to service_role;


create or replace function reset_candidate_stage_status(
  p_app_id uuid,
  p_stage  stage
)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') then
    raise exception 'only administrators can reset candidate status'
      using errcode = '42501';
  end if;

  -- False when the id matched no application, as before.
  return apply_candidate_transition(
    array[p_app_id],
    p_stage,
    'in_progress',
    'Deliberation RPC: reset to ' || cohort_stage(p_stage)::text || ' in_progress',
    auth.uid()
  ) > 0;
end;
$$;

revoke all on function reset_candidate_stage_status(uuid, stage) from public, anon;
grant execute on function reset_candidate_stage_status(uuid, stage) to authenticated;

create or replace function reset_candidate_stage_status_for_actor(
  p_app_id uuid,
  p_stage  stage,
  p_actor  uuid
)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'reset_candidate_stage_status_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  -- False when the id matched no application.
  return apply_candidate_transition(
    array[p_app_id],
    p_stage,
    'in_progress',
    'Deliberation RPC: reset to ' || cohort_stage(p_stage)::text || ' in_progress',
    p_actor
  ) > 0;
end;
$$;

revoke all on function reset_candidate_stage_status_for_actor(uuid, stage, uuid) from public, anon, authenticated;
grant execute on function reset_candidate_stage_status_for_actor(uuid, stage, uuid) to service_role;

-- The old four-argument core, now unused: every entry point above calls the
-- five-argument one.
drop function if exists apply_candidate_transition(uuid[], stage, application_status, text);

commit;

-- Migration 055: Retire duplicated RPCs and one dead table.
--
-- Three findings from a schema audit. None of them change observable behaviour;
-- every RPC the application calls keeps its name, signature and return type.
--
-- 1. `get_demographics_summary(uuid)` was a one-line pass-through to
--    `get_demographics_breakdown(uuid)` with no caller anywhere in the client,
--    the server, or the migrations. Dropped.
--
--    `get_demographics_breakdown` is deliberately kept. It is also currently
--    uncalled — client/src/api/demographics.ts aggregates in the browser from
--    raw `users`/`applications`/`demographics` rows instead — but it is the
--    SECURITY DEFINER path that would keep those rows server-side, so it is the
--    half of the pair worth preserving, not the half worth deleting.
--
-- 2. `batch_advance_candidates`, `batch_set_candidate_status` and
--    `reset_candidate_stage_status` were the same function written three times:
--    admin gate, loop over the ids, UPDATE applications, INSERT
--    application_events, with only the note string and the target-stage rule
--    differing. They now share one core. The core is also set-based rather than
--    a row-at-a-time loop, for the same reason as migration 054 — one statement
--    instead of N, so a large deliberation batch is one round of work.
--
-- 3. `coffee_chat_preferences` has no reader or writer in the application and no
--    function in the schema touches it; it exists only as a table, two policies
--    and an index. Dropped, but guarded: if it somehow holds rows, this
--    migration aborts rather than destroying them.


-- ---------------------------------------------------------------------------
-- 1. Drop the demographics alias
-- ---------------------------------------------------------------------------

drop function if exists get_demographics_summary(uuid);


-- ---------------------------------------------------------------------------
-- 2. One core for the three candidate-transition RPCs
-- ---------------------------------------------------------------------------

-- Internal. The admin gate lives in the three public wrappers below, each of
-- which keeps its own error message, so this is revoked from every client role
-- and is reachable only from those SECURITY DEFINER wrappers.
--
-- `p_target_stage` null means "leave each row where it is", which is what
-- batch_set_candidate_status needs: a decided candidate sitting at
-- group_showcase moves to 'decision', everyone else stays put. A non-null
-- target is applied to every row, mapped through cohort_stage() so that
-- 'final_round' lands on the 'group_showcase' cohort.
create or replace function apply_candidate_transition(
  p_app_ids      uuid[],
  p_target_stage stage,
  p_status       application_status,
  p_note         text
)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_actor   uuid    := auth.uid();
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
                  when v_target is not null                            then v_target
                  when v_decided and prev.stage = 'group_showcase'     then 'decision'::stage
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

revoke all on function apply_candidate_transition(uuid[], stage, application_status, text)
  from public, anon, authenticated;

comment on function apply_candidate_transition(uuid[], stage, application_status, text) is
  'Internal core shared by batch_advance_candidates, batch_set_candidate_status and reset_candidate_stage_status. Not granted to any client role; the admin gate lives in those wrappers.';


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
    'Deliberation RPC: batch advanced to ' || cohort_stage(p_target_stage)::text
  );
end;
$$;

revoke all on function batch_advance_candidates(uuid[], stage) from public, anon;
grant execute on function batch_advance_candidates(uuid[], stage) to authenticated;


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
    coalesce(p_note, 'Deliberation RPC: status set to ' || p_status::text)
  );
end;
$$;

revoke all on function batch_set_candidate_status(uuid[], application_status, text) from public, anon;
grant execute on function batch_set_candidate_status(uuid[], application_status, text) to authenticated;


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

  -- Returns false when the id matched no application, as before.
  return apply_candidate_transition(
    array[p_app_id],
    p_stage,
    'in_progress',
    'Deliberation RPC: reset to ' || cohort_stage(p_stage)::text || ' in_progress'
  ) > 0;
end;
$$;

revoke all on function reset_candidate_stage_status(uuid, stage) from public, anon;
grant execute on function reset_candidate_stage_status(uuid, stage) to authenticated;


-- ---------------------------------------------------------------------------
-- 3. Drop the dead coffee chat preferences table
-- ---------------------------------------------------------------------------

-- Nothing has ever written to this table, but refuse to guess: abort the
-- migration rather than drop rows that turn out to exist.
do $$
declare
  v_rows integer;
begin
  if to_regclass('public.coffee_chat_preferences') is null then
    return;
  end if;

  execute 'select count(*) from coffee_chat_preferences' into v_rows;

  if v_rows > 0 then
    raise exception
      'coffee_chat_preferences holds % row(s); audit them before dropping the table', v_rows;
  end if;
end $$;

drop index if exists idx_coffee_chat_preferences_member;
drop table if exists coffee_chat_preferences;

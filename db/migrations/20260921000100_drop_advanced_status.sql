-- Remove the unused 'advanced' value from application_status.
--
-- Nothing has ever written it. Advancing writes 'in_progress' (the advance and
-- reset RPCs hardcode it), withdrawal writes 'withdrawn', and since the previous
-- release /api/deliberation/status accepts only 'accepted' or 'rejected'. Every
-- occurrence in the repository's history is a test fixture. Its only effect was
-- to invite readers: five places branched on a value that could not occur, and
-- the one route that could have written it would have produced a candidate
-- marked Advanced whose stage never moved.
--
-- Postgres cannot drop an enum value in place, so the type is rebuilt:
--
--   1. refuse outright if any row holds 'advanced' — checked here, inside the
--      transaction that changes the type, not only by the audit script run
--      beforehand, so the check and the change cannot be separated by a write;
--   2. drop the two functions whose signatures name the type;
--   3. rename the old type aside, create the new one, move the three columns
--      across (the index on applications.status is rebuilt with its column),
--      and drop the old type;
--   4. recreate both functions exactly as db/schema.sql defines them, WITH
--      their grants. That last part is not bookkeeping: a newly created function
--      is executable by PUBLIC by default, and apply_candidate_transition — which
--      writes status and the audit log — is deliberately revoked from every role,
--      service role included. Recreating it without the revoke would expose it.
--
-- application_events is append-only (trg_prevent_audit_mutation raises on
-- UPDATE). A column type change rewrites the table without firing row
-- triggers, so the rewrite is permitted — rehearsed against the real schema.
-- It is also why step 1 matters: were any event recording 'advanced', there
-- would be no honest way to clear it.
--
-- Checked read-only against production on 2026-09-21: no row in applications
-- or application_events holds 'advanced'; the two tables total under 1 MB, so
-- the ACCESS EXCLUSIVE lock lasts milliseconds.
--
-- The surviving values keep their relative order (in_progress < accepted <
-- rejected < withdrawn), so nothing that compares or sorts by status changes.

begin;

do $$
begin
  if exists (select 1 from applications where status::text = 'advanced')
     or exists (select 1 from application_events
                where from_status::text = 'advanced' or to_status::text = 'advanced')
  then
    raise exception 'application_status still has rows holding ''advanced''; refusing to drop the value'
      using errcode = 'P0001';
  end if;
end;
$$;

drop function batch_set_candidate_status_for_actor(uuid[], application_status, text, uuid);
drop function apply_candidate_transition(uuid[], stage, application_status, text, uuid);

alter type application_status rename to application_status_old;
create type application_status as enum ('in_progress', 'accepted', 'rejected', 'withdrawn');

alter table applications alter column status drop default;
alter table applications
  alter column status type application_status using status::text::application_status;
alter table applications alter column status set default 'in_progress';

alter table application_events
  alter column from_status type application_status using from_status::text::application_status,
  alter column to_status   type application_status using to_status::text::application_status;

drop type application_status_old;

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

commit;

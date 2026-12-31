-- ===========================================================================
-- Someone rejected before their session keeps their place in its groups.
--
-- They used to leave the group at once. Members can see groups, so the empty
-- place gave the decision away. Only the function changes: anyone who already
-- left a group this way is not put back.
-- ===========================================================================

begin;

-- Someone who withdraws, or is put back a round, gives up a session still to come
-- and their place in its groups. One that has happened stays on record. Being
-- rejected gives up neither before the Decision round: losing the session would
-- tell them, and leaving the group would tell its members. Admins don't see
-- rejected people in groups anyway (inRound in server/src/authz/policies.ts).
create or replace function release_session_signup() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform leave_session_group(new.id, m.group_id)
     from pnm_group_members m
     join pnm_groups g on g.id = m.group_id
     join round_sessions s on s.id = g.session_id
    where m.application_id = new.id and s.starts_at > now()
      and (new.status = 'withdrawn' or new.stage < m.stage);
  delete from session_signups g using round_sessions s
   where g.application_id = new.id and s.id = g.session_id and s.starts_at > now()
     and (new.status = 'withdrawn' or new.stage < g.stage);
  return new;
end;
$$;

commit;

-- ===========================================================================
-- Let an applicant with history delete their account.
--
-- Submitting records the applicant as the actor of an application_events row.
-- Deleting their users row makes actor_id's ON DELETE SET NULL update that row,
-- and the append-only trigger refused it, so delete_applicant_account failed
-- for everyone who had applied through the form.
--
-- Blanking the actor is now the one change allowed. Everything else still
-- raises.
-- ===========================================================================

begin;

create or replace function prevent_audit_mutation()
returns trigger as $$
begin
  if old.actor_id is not null and new.actor_id is null
     and to_jsonb(new) - 'actor_id' = to_jsonb(old) - 'actor_id' then
    return new;
  end if;
  raise exception 'application_events is append-only';
end;
$$ language plpgsql;

commit;

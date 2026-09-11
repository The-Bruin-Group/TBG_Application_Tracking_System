-- At least one active admin must always remain.
--
-- Only an admin can change roles (the Team screen), so demoting, deactivating or
-- deleting the last active admin leaves nobody able to promote anyone again
-- short of editing the database by hand. Nothing prevented it: not RLS, not the
-- Worker.
--
-- This is a rule about which states the users table may be in, not about who is
-- asking, so it lives here rather than in the Worker. That also covers every
-- path that can remove an admin — a role change, is_active, deleting the auth
-- user (which cascades here), and hand-written SQL.
--
-- The check runs AFTER the row changes, so a single statement that demotes one
-- admin while promoting another passes. Two concurrent transactions that each
-- demote a different one of the last two admins would each still see the other
-- as an admin and both commit; the transaction-scoped advisory lock serializes
-- the checks, so the second one runs after the first has committed, sees no
-- admin left, and fails.
--
-- db/schema.sql carries the same definition.

begin;

create or replace function ensure_an_active_admin_remains() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext('users.keep_an_active_admin'));

  if not exists (select 1 from users where role = 'admin' and is_active) then
    raise exception 'at least one active admin must remain'
      using errcode = '23514',
            hint = 'Promote another member to admin first.';
  end if;

  return null;
end;
$$;

drop trigger if exists users_keep_an_active_admin on users;
create trigger users_keep_an_active_admin
  after update of role, is_active or delete on users
  for each row
  when (old.role = 'admin' and old.is_active)
  execute function ensure_an_active_admin_remains();

commit;

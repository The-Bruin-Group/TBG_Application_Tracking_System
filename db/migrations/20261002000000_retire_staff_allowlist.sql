-- ---------------------------------------------------------------------------
-- Retire the staff invite allowlist
-- ---------------------------------------------------------------------------
-- Staff access used to be pre-authorized by email: an admin added an address to
-- staff_allowlist, and handle_new_user() read it at signup to grant the role.
-- In practice the people made staff are club applicants who ALREADY have an
-- account, so the invite never fired for them -- and inviting at a guessed email
-- (@ucla.edu vs @g.ucla.edu vs @gmail.com) created split identities that left
-- the real account stuck as an applicant.
--
-- New model: everyone signs up as an applicant; an admin promotes an existing
-- account from the Team screen (an ordinary users.role update, already guarded by
-- enforce_staff_email_domain and the keep-an-active-admin trigger). There is no
-- longer anything to pre-authorize, so the allowlist and its signup-time lookup
-- go away.
--
-- Order matters: redefine handle_new_user() to stop touching staff_allowlist
-- BEFORE dropping the table, so a signup racing this migration can never run a
-- function that references a table that is already gone.

create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  first_name   text := btrim(coalesce(new.raw_user_meta_data ->> 'first_name', ''));
  last_name    text := btrim(coalesce(new.raw_user_meta_data ->> 'last_name', ''));
  new_ucla_uid varchar(9) := new.raw_user_meta_data ->> 'ucla_uid';
begin
  -- Every signup is an applicant now. Staff roles are granted afterwards by an
  -- admin, never at account creation. Names come only from the signup form.
  insert into public.users (id, first_name, last_name, email, role, ucla_uid)
  values (
    new.id,
    coalesce(nullif(first_name, ''), split_part(new.email, '@', 1)),
    coalesce(last_name, ''),
    new.email,
    'applicant',
    new_ucla_uid
  )
  on conflict (id) do nothing;

  -- Unchanged: claim an application that was imported before its applicant had
  -- an account, matching on ucla_uid when present and on email otherwise.
  if new_ucla_uid is not null then
    update applications
       set applicant_id = new.id
     where applicant_id is null
       and ucla_uid = new_ucla_uid
       and lower(email) = lower(new.email::text)
       and cycle_id = (select id from cycles where is_active limit 1);
  else
    update applications
       set applicant_id = new.id
     where applicant_id is null
       and lower(email) = lower(new.email::text)
       and cycle_id = (select id from cycles where is_active limit 1);
  end if;

  return new;
end;
$$;

-- The table's own domain trigger and index drop with it; so do its RLS policies
-- and the invited_by foreign key. Nothing references staff_allowlist as a FK
-- target, so no dependent drops are needed.
drop trigger if exists staff_allowlist_domain on staff_allowlist;
drop table if exists staff_allowlist;

-- ===========================================================================
-- Sign up without a UCLA UID (#178).
--
-- Two changes to handle_new_user(), and none to stored data:
--
--   * It no longer reads ucla_uid from the signup form. The column stays, with
--     every value already in it.
--   * It no longer links an imported application to the new account. Without the
--     UID the only thing left to match on is an email nobody has verified, so
--     anyone could sign up with someone else's address and read their
--     application. Applicants now apply in the app, where the application
--     belongs to the account from the start.
-- ===========================================================================

create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  first_name text := btrim(coalesce(new.raw_user_meta_data ->> 'first_name', ''));
  last_name  text := btrim(coalesce(new.raw_user_meta_data ->> 'last_name', ''));
begin
  -- Every signup is an applicant. Staff roles are granted afterwards by an admin
  -- updating users.role, never at account creation. Names come only from the
  -- signup form.
  --
  -- Nothing is claimed here: the address is not proven to be theirs, so an
  -- imported application that matches it stays unlinked (#178).
  insert into public.users (id, first_name, last_name, email, role)
  values (
    new.id,
    coalesce(nullif(first_name, ''), split_part(new.email, '@', 1)),
    last_name,
    new.email,
    'applicant'
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

-- 042: Add UCLA UID and restore webhook sync secret
begin;

-- 1. Add ucla_uid to users and applications
alter table users
  add column ucla_uid varchar(9) unique check (ucla_uid ~ '^[0-9]{9}$');

alter table applications
  add column ucla_uid varchar(9) check (ucla_uid ~ '^[0-9]{9}$');

create unique index if not exists applications_cycle_ucla_uid_idx on applications (cycle_id, ucla_uid);

-- 2. Restore webhook_secret on cycles table (dropped in 037)
alter table cycles
  add column if not exists webhook_secret text not null default encode(gen_random_bytes(16), 'hex');

-- 3. Update handle_new_user to handle ucla_uid
create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  allowed_role role;
  first_name   text := coalesce(new.raw_user_meta_data ->> 'first_name', '');
  last_name    text := coalesce(new.raw_user_meta_data ->> 'last_name', '');
  new_ucla_uid varchar(9) := new.raw_user_meta_data ->> 'ucla_uid';
begin
  select a.role into allowed_role
  from staff_allowlist a
  where a.email = new.email;

  -- Belt and braces: the allowlist should never hold an off-domain address, but
  -- if one predates the rule it does not grant anything.
  if allowed_role is not null and not email_domain_allows_staff(new.email::citext) then
    allowed_role := null;
  end if;

  if first_name = '' and allowed_role is not null then
    select split_part(coalesce(a.full_name, ''), ' ', 1),
           nullif(substr(coalesce(a.full_name, ''), strpos(coalesce(a.full_name, ''), ' ') + 1), '')
      into first_name, last_name
    from staff_allowlist a where a.email = new.email;
  end if;

  perform set_config('ats.bypass_users_protect', '1', true);

  insert into public.users (id, first_name, last_name, email, role, ucla_uid)
  values (
    new.id,
    coalesce(nullif(first_name, ''), split_part(new.email, '@', 1)),
    coalesce(nullif(last_name, ''), ''),
    new.email,
    coalesce(allowed_role, 'applicant'),
    new_ucla_uid
  )
  on conflict (id) do nothing;

  if allowed_role is not null then
    update staff_allowlist set claimed_at = now() where email = new.email;
  end if;

  if new_ucla_uid is not null then
    update applications
       set applicant_id = new.id
     where applicant_id is null
       and ucla_uid = new_ucla_uid
       and cycle_id = (select id from cycles where is_active limit 1);
  else
    update applications
       set applicant_id = new.id
     where applicant_id is null
       and lower(email) = lower(new.email::text)
       and cycle_id = (select id from cycles where is_active limit 1);
  end if;

  perform set_config('ats.bypass_users_protect', '', true);
  return new;
end;
$$;

commit;

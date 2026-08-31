create or replace function protect_users_role() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if current_setting('ats.bypass_users_protect', true) = '1' then return new; end if;

  if (new.role is distinct from old.role or new.is_active is distinct from old.is_active) then
    if not current_role_is('admin') then
      raise exception 'only administrators can modify user roles or active status' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create or replace function protect_users_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if current_setting('ats.bypass_users_protect', true) = '1' then return new; end if;

  if not current_role_is('admin') then
    if new.role is distinct from 'applicant' then
      new.role := 'applicant';
    end if;
  end if;
  return new;
end;
$$;

create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  allowed_role role;
  first_name   text := coalesce(new.raw_user_meta_data ->> 'first_name', '');
  last_name    text := coalesce(new.raw_user_meta_data ->> 'last_name', '');
begin
  select a.role into allowed_role
  from staff_allowlist a
  where lower(a.email) = lower(new.email::text);

  -- Belt and braces: the allowlist should never hold an off-domain address, but
  -- if one predates the rule it does not grant anything.
  if allowed_role is not null and not email_domain_allows_staff(new.email::citext) then
    allowed_role := null;
  end if;

  if first_name = '' and allowed_role is not null then
    select split_part(coalesce(a.full_name, ''), ' ', 1),
           nullif(substr(coalesce(a.full_name, ''), strpos(coalesce(a.full_name, ''), ' ') + 1), '')
      into first_name, last_name
    from staff_allowlist a where lower(a.email) = lower(new.email::text);
  end if;

  perform set_config('ats.bypass_users_protect', '1', true);

  insert into public.users (id, first_name, last_name, email, role)
  values (
    new.id,
    coalesce(nullif(first_name, ''), split_part(new.email, '@', 1)),
    coalesce(nullif(last_name, ''), ''),
    new.email,
    coalesce(allowed_role, 'applicant')
  )
  on conflict (id) do nothing;

  if allowed_role is not null then
    update staff_allowlist set claimed_at = now() where lower(email) = lower(new.email::text);
  end if;

  update applications
     set applicant_id = new.id
   where applicant_id is null
     and lower(email) = lower(new.email::text)
     and cycle_id = (select id from cycles where is_active limit 1);

  perform set_config('ats.bypass_users_protect', '', true);
  return new;
end;
$$;

create or replace function protect_application_stage_status() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if current_setting('ats.bypass_users_protect', true) = '1' then return new; end if;

  if not current_role_is('admin') then
    if (new.stage is distinct from old.stage) then
      raise exception 'only administrators can modify application stage' using errcode = '42501';
    end if;
    if (new.status is distinct from old.status) then
      raise exception 'only administrators can modify application status' using errcode = '42501';
    end if;
    if (new.pool is distinct from old.pool) then
      raise exception 'only administrators can modify application pool' using errcode = '42501';
    end if;
    if (new.cycle_id is distinct from old.cycle_id) then
      raise exception 'only administrators can modify application cycle_id' using errcode = '42501';
    end if;
    if (new.applicant_id is distinct from old.applicant_id) then
      raise exception 'only administrators can reassign applicant_id' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create or replace function protect_application_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if current_setting('ats.bypass_users_protect', true) = '1' then return new; end if;

  if not current_role_is('admin') then
    if new.stage is distinct from 'application' then
      new.stage := 'application';
    end if;
    if new.status is distinct from 'in_progress' then
      new.status := 'in_progress';
    end if;
  end if;
  return new;
end;
$$;

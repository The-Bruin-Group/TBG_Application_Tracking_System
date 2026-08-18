-- 005 — Staff roles are limited to approved email domains
--
-- The allowlist already stops a stranger from *becoming* staff by signing up.
-- What it did not stop was a staff role being attached to an address that is not
-- a club address: an admin could promote any account from the Team screen, and
-- the allowlist accepted any email. One typo or one compromised admin session
-- was enough.
--
-- This makes the rule structural. A staff role requires an email on an approved
-- domain, enforced by trigger, so it holds no matter which path is taken — the
-- Team screen, a direct API call, or the SQL editor.
--
-- An empty `staff_email_domains` allows every domain. That is deliberate: an
-- unconfigured install must not lock its own admins out. Add a row to switch
-- enforcement on.

begin;

create table if not exists staff_email_domains (
  domain   citext primary key,
  note     text,
  added_at timestamptz not null default now()
);

comment on table staff_email_domains is
  'Domains permitted to hold admin/member roles. Empty means unrestricted.';

alter table staff_email_domains enable row level security;

-- Readable by staff so the Team screen can explain why a promotion was refused.
create policy staff_email_domains_read on staff_email_domains for select
  using (is_staff());

create policy staff_email_domains_admin_write on staff_email_domains for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

create or replace function email_domain_allows_staff(p_email citext) returns boolean
language sql stable security definer set search_path = public as $$
  select
    not exists (select 1 from staff_email_domains)
    or exists (
      select 1 from staff_email_domains d
      where d.domain = split_part(lower(p_email::text), '@', 2)::citext
    );
$$;

comment on function email_domain_allows_staff(citext) is
  'True if this address may hold a staff role. Always true while no domains are configured.';

-- ---------------------------------------------------------------------------
-- Enforce it wherever a staff role can be set
-- ---------------------------------------------------------------------------

create or replace function enforce_staff_email_domain() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.role in ('admin', 'member') and not email_domain_allows_staff(new.email) then
    raise exception
      'Staff roles are limited to approved email domains; % is not on one.', new.email
      using errcode = '42501',
            hint = 'Add the domain to staff_email_domains, or use a club address.';
  end if;
  return new;
end;
$$;

drop trigger if exists users_staff_domain on users;
create trigger users_staff_domain
  before insert or update of role, email on users
  for each row execute function enforce_staff_email_domain();

drop trigger if exists staff_allowlist_domain on staff_allowlist;
create trigger staff_allowlist_domain
  before insert or update of role, email on staff_allowlist
  for each row execute function enforce_staff_email_domain();

-- ---------------------------------------------------------------------------
-- Signup: an off-domain address quietly becomes an applicant
-- ---------------------------------------------------------------------------

-- Downgrading rather than raising matters: raising here would abort the signup
-- itself, so a stale allowlist row would leave someone unable to create any
-- account at all.
create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  allowed_role role;
  first_name   text := coalesce(new.raw_user_meta_data ->> 'first_name', '');
  last_name    text := coalesce(new.raw_user_meta_data ->> 'last_name', '');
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
    update staff_allowlist set claimed_at = now() where email = new.email;
  end if;

  update applications
     set applicant_id = new.id
   where applicant_id is null
     and lower(email) = lower(new.email::text)
     and cycle_id = (select id from cycles where is_active limit 1);

  return new;
end;
$$;

commit;

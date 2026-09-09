-- Migration: staff names — stop guessing them, and let people fix their own.
--
-- Three problems, one root cause. The invite form collected a single free-text
-- "full name" while `users` stores `first_name`/`last_name` separately, so both
-- the invite email and handle_new_user() had to guess where the split went, and
-- they guessed differently:
--
--   'Cher'          -> first 'Cher', last 'Cher'  (stored as "Cher Cher")
--   '  Jose  Ruiz ' -> first '',     last '  Jose  Ruiz '
--
-- strpos() returns 0 when there is no space, so substr(name, 0 + 1) handed back
-- the whole string as the surname. Nobody could repair the result afterwards:
-- the only write policy on `users` is admin-only, and no admin screen edited a
-- name either.
--
-- 1. Carry first/last name separately on the allowlist so there is nothing to guess.
-- 2. Fix the fallback split for allowlist rows that predate this.
-- 3. Repair rows already stored wrong.
-- 4. Add update_own_name() so staff can correct themselves.

-- ---------------------------------------------------------------------------
-- 1. Separate name columns on the allowlist
-- ---------------------------------------------------------------------------

alter table staff_allowlist add column if not exists first_name text;
alter table staff_allowlist add column if not exists last_name  text;

comment on column staff_allowlist.first_name is
  'Set by the invite form. Preferred over full_name by handle_new_user().';
comment on column staff_allowlist.last_name is
  'Set by the invite form. May be empty for mononyms — never inferred.';

-- ---------------------------------------------------------------------------
-- 2. One correct splitter, used for backfill and as the signup fallback
-- ---------------------------------------------------------------------------

-- Returns (first, last). A name with no space is all first name and an EMPTY
-- surname — that is the bug this migration exists to kill, so it is expressed
-- once, here, rather than repeated at each call site.
create or replace function split_full_name(p_name text)
returns table (first_name text, last_name text)
language sql immutable as $$
  with cleaned as (
    -- Collapse runs of whitespace and trim, so '  Jose  Ruiz ' behaves like
    -- 'Jose Ruiz' instead of parsing to an empty first name.
    select btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')) as n
  )
  select
    case when n = '' then '' else split_part(n, ' ', 1) end,
    case
      when n = '' then ''
      when strpos(n, ' ') = 0 then ''            -- mononym: no surname, not a copy
      else substr(n, strpos(n, ' ') + 1)
    end
  from cleaned;
$$;

comment on function split_full_name(text) is
  'Best-effort first/last split for legacy single-field names. New invites carry '
  'the two parts separately and must not call this.';

-- A set-returning function cannot be laterally joined against the UPDATE target,
-- so the split comes back as a row subquery instead.
update staff_allowlist a
   set (first_name, last_name) =
       (select s.first_name, s.last_name from split_full_name(a.full_name) s)
 where a.first_name is null
   and coalesce(a.full_name, '') <> '';

-- ---------------------------------------------------------------------------
-- 3. Signup: prefer the explicit columns, fall back to the fixed splitter
-- ---------------------------------------------------------------------------

create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  allowed_role role;
  first_name   text := btrim(coalesce(new.raw_user_meta_data ->> 'first_name', ''));
  last_name    text := btrim(coalesce(new.raw_user_meta_data ->> 'last_name', ''));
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

  -- The signup form supplies its own names; only reach for the invite when it
  -- did not. Explicit allowlist columns win over the legacy single field.
  if first_name = '' and allowed_role is not null then
    select btrim(coalesce(a.first_name, s.first_name)),
           btrim(coalesce(a.last_name,  s.last_name))
      into first_name, last_name
    from staff_allowlist a
    cross join lateral split_full_name(a.full_name) s
    where a.email = new.email;
  end if;

  perform set_config('ats.bypass_users_protect', '1', true);

  insert into public.users (id, first_name, last_name, email, role, ucla_uid)
  values (
    new.id,
    coalesce(nullif(first_name, ''), split_part(new.email, '@', 1)),
    coalesce(last_name, ''),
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
       and lower(email) = lower(new.email::text)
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

-- ---------------------------------------------------------------------------
-- 4. Repair rows already stored wrong
-- ---------------------------------------------------------------------------

-- Only the unambiguous case: first_name = last_name AND the allowlist recorded a
-- single-word name for that address. A genuine 'Sirhan Sirhan' is not touched,
-- because its allowlist entry contains a space. Anyone whose first name fell
-- back to their email local part is left alone — that needs a human, and the
-- settings page now exists for it.
update users u
   set last_name = ''
  from staff_allowlist a
 where a.email = u.email
   and u.first_name = u.last_name
   and u.role in ('admin', 'member')
   and strpos(btrim(regexp_replace(coalesce(a.full_name, ''), '\s+', ' ', 'g')), ' ') = 0
   and btrim(coalesce(a.full_name, '')) <> '';

-- ---------------------------------------------------------------------------
-- 4b. Mononyms should not carry a trailing space
-- ---------------------------------------------------------------------------

-- full_name is generated as `first_name || ' ' || last_name`, so an empty
-- surname produced "Cher " — which then flowed into the `order by u.full_name`
-- rosters and every avatar label. Empty surnames are now legitimate (see the
-- mononym case above), so wrap the expression in btrim. Nothing depends on this
-- column via a view, so the drop/re-add is contained to this statement.
alter table users drop column full_name;
alter table users add column full_name text
  generated always as (btrim(first_name || ' ' || last_name)) stored;

-- ---------------------------------------------------------------------------
-- 5. Self-service name edits for staff
-- ---------------------------------------------------------------------------

-- Deliberately NOT an RLS policy. A self-update policy on `users` would also
-- expose `email` (the allowlist join key) and `ucla_uid` (what ties an account
-- to its application row) to the same writer. This touches two columns and
-- nothing else.
create or replace function update_own_name(p_first text, p_last text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_first text := btrim(coalesce(p_first, ''));
  v_last  text := btrim(coalesce(p_last,  ''));
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  -- Settings is a staff screen. Applicant names come from their application and
  -- are used to match submissions, so they are not self-editable here.
  if not is_staff() then
    raise exception 'only club members and admins can edit their name'
      using errcode = '42501';
  end if;

  if v_first = '' then
    raise exception 'first name is required' using errcode = '22023';
  end if;

  if length(v_first) > 100 or length(v_last) > 100 then
    raise exception 'name is too long' using errcode = '22001';
  end if;

  update users
     set first_name = v_first,
         last_name  = v_last
   where id = auth.uid();
end;
$$;

revoke all on function update_own_name(text, text) from public, anon;
grant execute on function update_own_name(text, text) to authenticated;

comment on function update_own_name(text, text) is
  'Lets a signed-in staff member correct their own first/last name. Scoped to '
  'those two columns so email and ucla_uid stay admin-only.';

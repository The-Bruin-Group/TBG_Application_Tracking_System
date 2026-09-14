-- Stage 3d: the protect_* triggers go, and client roles lose table writes.
--
-- The seven protect_* functions (eight triggers: protect_review_phase guards
-- both reviews and pairwise_comparisons) checked who was writing —
-- current_role_is('admin') — and let admins through. The stage-0 shim makes the
-- Worker's service key count as admin, so for every write the Worker makes they
-- already did nothing: stage 1 moved each rule into the Worker
-- (server/src/authz/phase.ts; data/reviews.ts, pairwise.ts, deliberation.ts,
-- applications.ts, team.ts). What they still did was police the browser's
-- direct writes through PostgREST, which RLS allows on a few tables until
-- stage 4 — an applicant updating their own application, a member their own
-- review, comparison or vote.
--
-- So the triggers go together with those writes. The browser has written no
-- table since stage 2 (client/src/__tests__/architecture.test.ts), so anon and
-- authenticated lose INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES and TRIGGER on
-- every public table and view, and USAGE/UPDATE on sequences. The RLS write
-- policies become unreachable; stage 4 drops them with the read policies. Reads
-- are unchanged. Default privileges keep new tables and sequences the same.
--
-- Writers that remain: the Worker (service role, which bypasses RLS), Supabase
-- Auth's signup trigger handle_new_user (SECURITY DEFINER), and direct
-- connections (migrations, the SQL editor). Direct connections were treated as
-- non-admins by these triggers — an insert had its stage/status reset, a stage
-- change was refused — which no longer happens.
--
-- handle_new_user set ats.bypass_users_protect so the signup could create a
-- staff user from the invite list and link an imported application past two of
-- these triggers. Nothing reads the flag now, so it is re-created without it.
--
-- Rules that are about the data rather than the writer stay: the last active
-- admin (users_keep_an_active_admin), the staff email domain, group capacity,
-- review score ranges, immutable application_events, and the derived cohort and
-- pool.
--
-- db/schema.sql carries the same statements.

begin;

drop trigger if exists users_role_protection on users;
drop trigger if exists users_insert_protection on users;
drop trigger if exists protect_application_stage_status_trg on applications;
drop trigger if exists protect_application_insert_trg on applications;
drop trigger if exists protect_review_phase_trg on reviews;
drop trigger if exists protect_pairwise_phase_trg on pairwise_comparisons;
drop trigger if exists trg_protect_pairwise_immutable on pairwise_comparisons;
drop trigger if exists protect_deliberation_vote_phase_trg on deliberation_votes;

drop function if exists protect_users_role();
drop function if exists protect_users_insert();
drop function if exists protect_application_stage_status();
drop function if exists protect_application_insert();
drop function if exists protect_review_phase();
drop function if exists protect_pairwise_immutable_fields();
drop function if exists protect_deliberation_vote_phase();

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

  return new;
end;
$$;

revoke insert, update, delete, truncate, references, trigger
  on all tables in schema public from anon, authenticated;
revoke usage, update on all sequences in schema public from anon, authenticated;

alter default privileges for role postgres in schema public
  revoke insert, update, delete, truncate, references, trigger on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke usage, update on sequences from anon, authenticated;

commit;

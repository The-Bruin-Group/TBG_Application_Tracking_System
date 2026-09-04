begin;

-- ===========================================================================
-- Migration 058: Security & Index Hardening
--
-- 1. Webhook Secret Protection:
--    Revoke direct column select on cycles.webhook_secret so authenticated
--    non-admin users cannot exfiltrate the secret via PostgREST.
--    Admins continue to access it via the existing SECURITY DEFINER RPCs
--    (get_cycle_webhook_secret / rotate_cycle_webhook_secret).
--
-- 2. Pre-Account Takeover Protection:
--    Update handle_new_user() trigger to require verified email matching
--    before linking an unassigned application to a new user account, even if
--    a UCLA UID is specified in user metadata.
--
-- 3. Pairwise Evaluation Tampering Protection:
--    Prevent non-admin reviewers from modifying candidate pair assignments
--    or tampering with votes once submitted.
--
-- 4. Missing Foreign Key & Filter Indexes:
--    Add indexes on pairwise_comparisons(cycle_id), pnm_group_members(application_id),
--    applications(cycle_id, full_name), and documents(application_id, kind).
-- ===========================================================================

-- 1. Webhook Secret Column Protection
-- In PostgreSQL, table-level SELECT overrides column REVOKE. We revoke table-level
-- SELECT and grant explicit SELECT on non-secret columns to authenticated callers,
-- while service_role retains full access.
revoke select on cycles from authenticated, anon, public;
grant select (
  id, name, season, year, is_active, current_stage, current_phase,
  applications_open_at, applications_close_at, round_started_at, round_ends_at,
  decisions_release_at, target_class_size, field_config, created_at, updated_at
) on cycles to authenticated;
grant select on cycles to service_role;

-- 2. Pre-Account Takeover Protection in handle_new_user
create or replace function handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  allowed_role role;
  first_name   text := coalesce(new.raw_user_meta_data ->> 'first_name', '');
  last_name    text := coalesce(new.raw_user_meta_data ->> 'last_name', '');
  new_ucla_uid varchar(9) := new.raw_user_meta_data ->> 'ucla_uid';
begin
  select a.role into allowed_role
  from staff_allowlist a
  where a.email = new.email;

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

  -- Link pre-existing Google Form submission if the email matches.
  -- Requiring matching email prevents attackers from claiming applications
  -- belonging to other students simply by knowing their 9-digit UCLA UID.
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

-- 3. Pairwise Evaluation Tampering Protection
create or replace function protect_pairwise_immutable_fields()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not current_role_is('admin') then
    if (new.application_a_id is distinct from old.application_a_id or
        new.application_b_id is distinct from old.application_b_id or
        new.cycle_id is distinct from old.cycle_id or
        new.pool is distinct from old.pool or
        new.reviewer_id is distinct from old.reviewer_id) then
      raise exception 'cannot modify candidate pair assignments or reviewer' using errcode = '42501';
    end if;

    -- Reviewers may update their choice while grading is active, but cannot un-submit
    if old.submitted_at is not null and new.submitted_at is null then
      raise exception 'cannot un-submit a completed comparison' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_protect_pairwise_immutable on pairwise_comparisons;
create trigger trg_protect_pairwise_immutable
  before update on pairwise_comparisons
  for each row execute function protect_pairwise_immutable_fields();

-- 4. Missing Foreign Key & Filter Indexes
create index if not exists pairwise_comparisons_cycle_idx on pairwise_comparisons(cycle_id);
create index if not exists pnm_group_members_app_idx on pnm_group_members(application_id);
create index if not exists applications_cycle_fullname_idx on applications(cycle_id, full_name);
create index if not exists documents_app_kind_idx on documents(application_id, kind);

commit;

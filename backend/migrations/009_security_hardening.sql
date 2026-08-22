-- Migration 009: Database Security Hardening & SQL Verification Suite (R1 & R6)
--
-- Hardens PostgreSQL / Supabase security boundaries across all 3 roles (applicant, member, admin):
--   1. Role Escalation Protection: Triggers & policies ensuring users.role and users.is_active cannot be modified by non-admins.
--   2. Name-Blindness: Ensures reviewer_applications view strictly masks candidate names, emails, phones during Round 1 (stage = 'application') for non-admins.
--   3. Demographic Isolation: demographics table restricted to admin role for SELECT, with self-insert/update for applicants.
--   4. Review Queue & Score Isolation: review_scores and application_scores views secured with WHERE is_staff() to prevent score leakage; reviews_write_own policy restricted to staff.
--   5. Application Stage/Status Protection: Triggers prevent non-admins from mutating stage, status, pool, or cycle_id.
--   6. Application Events Insert Policy: Allows applicants to insert their own submission events.
--   7. Demographics Aggregation RPC: get_demographics_breakdown(p_cycle uuid) with SECURITY DEFINER and current_role_is('admin').
--   8. Post-Submission Protection: Responses and documents restricted from modification once submitted_at is set.

begin;

-- ---------------------------------------------------------------------------
-- 1. Role Escalation Protection (users.role & users.is_active)
-- ---------------------------------------------------------------------------

create or replace function protect_users_role() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (new.role is distinct from old.role or new.is_active is distinct from old.is_active) then
    if not current_role_is('admin') and auth.uid() is not null then
      raise exception 'only administrators can modify user roles or active status' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists users_role_protection on users;
create trigger users_role_protection
  before update on users
  for each row execute function protect_users_role();

create or replace function protect_users_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') and auth.uid() is not null then
    if new.role is distinct from 'applicant' then
      new.role := 'applicant';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists users_insert_protection on users;
create trigger users_insert_protection
  before insert on users
  for each row execute function protect_users_insert();

drop policy if exists users_admin_write on users;
create policy users_admin_write on users for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

-- ---------------------------------------------------------------------------
-- 2. Stage-Aware Name-Blindness in Resume Round (reviewer_applications)
-- ---------------------------------------------------------------------------

create or replace view reviewer_applications with (security_barrier = true) as
select
  a.id,
  a.cycle_id,
  a.pool,
  a.grad_year,
  a.standing,
  a.majors,
  a.minor,
  a.gpa,
  a.gpa_type,
  a.hear_about,
  a.stage,
  a.status,
  a.submitted_at,
  -- Stable pseudonym for the pairwise and grading screens, derived from the id
  'Candidate ' || upper(right(a.id::text, 4)) as display_code,
  case when (current_role_is('admin') or reviewer_may_see_names(a.cycle_id)) then a.first_name else null end as first_name,
  case when (current_role_is('admin') or reviewer_may_see_names(a.cycle_id)) then a.last_name  else null end as last_name,
  case when (current_role_is('admin') or reviewer_may_see_names(a.cycle_id)) then a.full_name  else null end as full_name,
  case when (current_role_is('admin') or reviewer_may_see_names(a.cycle_id)) then a.email      else null end as email,
  case when (current_role_is('admin') or reviewer_may_see_names(a.cycle_id)) then a.phone      else null end as phone,
  (current_role_is('admin') or reviewer_may_see_names(a.cycle_id)) as names_visible
from applications a
where is_staff();

comment on view reviewer_applications is
  'Reviewer-facing applications. Identifying columns are null during the resume round for non-admins.';

grant select on reviewer_applications to authenticated;

drop policy if exists documents_read on documents;
create policy documents_read on documents for select
  using (
    current_role_is('admin')
    or (current_role_is('member') and kind = 'name_blocked_resume')
    or exists (
      select 1 from applications a
      where a.id = application_id and a.applicant_id = auth.uid()
    )
  );

-- ---------------------------------------------------------------------------
-- 3. Strict Demographic Isolation (demographics table)
-- ---------------------------------------------------------------------------

drop policy if exists demographics_admin_only on demographics;
create policy demographics_admin_only on demographics for select
  using (current_role_is('admin'));

drop policy if exists demographics_admin_write on demographics;
create policy demographics_admin_write on demographics for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

drop policy if exists demographics_insert_self on demographics;
create policy demographics_insert_self on demographics for insert
  with check (
    exists (
      select 1 from applications a
      where a.id = application_id and a.applicant_id = auth.uid()
    )
  );

drop policy if exists demographics_update_own on demographics;
create policy demographics_update_own on demographics for update
  using (
    exists (
      select 1 from applications a
      where a.id = application_id and a.applicant_id = auth.uid()
    )
  )
  with check (
    exists (
      select 1 from applications a
      where a.id = application_id and a.applicant_id = auth.uid()
    )
  );

-- ---------------------------------------------------------------------------
-- 4. Review Queue & Score Isolation (review_scores, application_scores, reviews)
-- ---------------------------------------------------------------------------

create or replace view review_scores with (security_barrier = true) as
select
  r.id                as review_id,
  r.application_id,
  r.reviewer_id,
  r.stage,
  r.submitted_at,
  a.cycle_id,
  (
    select avg((e.value)::numeric)
    from jsonb_each(r.scores) e
    where jsonb_typeof(e.value) = 'number'
  ) as overall_score,
  (
    select count(*)
    from jsonb_each(r.scores) e
    where jsonb_typeof(e.value) = 'number'
  ) as scored_count,
  (select count(*) from round_categories rc
    where rc.cycle_id = a.cycle_id and rc.stage = r.stage) as category_count,
  (
    (select count(*) from round_categories rc
      where rc.cycle_id = a.cycle_id and rc.stage = r.stage) > 0
    and not exists (
      select 1 from round_categories rc
      where rc.cycle_id = a.cycle_id and rc.stage = r.stage
        and jsonb_typeof(r.scores -> rc.key) is distinct from 'number'
    )
  ) as is_complete
from reviews r
join applications a on a.id = r.application_id
where is_staff();

comment on view review_scores is
  'Per-review score metrics. Filtered to staff only to prevent applicant score snooping.';

grant select on review_scores to authenticated;

create or replace view application_scores with (security_barrier = true) as
select
  rs.application_id,
  rs.cycle_id,
  rs.stage,
  count(*) filter (where rs.submitted_at is not null and rs.is_complete) as complete_reviews,
  count(*)                                                                as total_reviews,
  avg(rs.overall_score) filter (where rs.submitted_at is not null and rs.is_complete) as mean_score,
  min(rs.overall_score) filter (where rs.submitted_at is not null and rs.is_complete) as low_score,
  max(rs.overall_score) filter (where rs.submitted_at is not null and rs.is_complete) as high_score
from review_scores rs
where is_staff()
group by rs.application_id, rs.cycle_id, rs.stage;

comment on view application_scores is
  'Aggregated application score metrics per stage. Filtered to staff only.';

grant select on application_scores to authenticated;

drop policy if exists reviews_own on reviews;
create policy reviews_own on reviews for select
  using (reviewer_id = auth.uid() or current_role_is('admin'));

drop policy if exists reviews_write_own on reviews;
create policy reviews_write_own on reviews for all
  using (reviewer_id = auth.uid() and is_staff())
  with check (reviewer_id = auth.uid() and is_staff());

drop policy if exists reviews_admin_write on reviews;
create policy reviews_admin_write on reviews for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

-- ---------------------------------------------------------------------------
-- 5. Application Stage/Status Protection
-- ---------------------------------------------------------------------------

create or replace function protect_application_stage_status() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') and auth.uid() is not null then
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

drop trigger if exists protect_application_stage_status_trg on applications;
create trigger protect_application_stage_status_trg
  before update on applications
  for each row execute function protect_application_stage_status();

create or replace function protect_application_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') and auth.uid() is not null then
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

drop trigger if exists protect_application_insert_trg on applications;
create trigger protect_application_insert_trg
  before insert on applications
  for each row execute function protect_application_insert();

-- ---------------------------------------------------------------------------
-- 6. Application Events Insert Policy
-- ---------------------------------------------------------------------------

drop policy if exists application_events_insert on application_events;
create policy application_events_insert on application_events for insert
  with check (
    is_staff()
    or (
      actor_id = auth.uid()
      and exists (
        select 1 from applications a
        where a.id = application_id and a.applicant_id = auth.uid()
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 7. Post-Submission Applicant Edit Lock
-- ---------------------------------------------------------------------------

drop policy if exists responses_write_own on application_responses;
create policy responses_write_own on application_responses for all
  using (
    current_role_is('admin')
    or exists (
      select 1 from applications a
      where a.id = application_id and a.applicant_id = auth.uid() and a.submitted_at is null
    )
  )
  with check (
    current_role_is('admin')
    or exists (
      select 1 from applications a
      where a.id = application_id and a.applicant_id = auth.uid() and a.submitted_at is null
    )
  );

drop policy if exists documents_write_own on documents;
create policy documents_write_own on documents for all
  using (
    current_role_is('admin')
    or exists (
      select 1 from applications a
      where a.id = application_id and a.applicant_id = auth.uid() and a.submitted_at is null
    )
  )
  with check (
    current_role_is('admin')
    or exists (
      select 1 from applications a
      where a.id = application_id and a.applicant_id = auth.uid() and a.submitted_at is null
    )
  );

-- ---------------------------------------------------------------------------
-- 8. Demographics Aggregation RPC (get_demographics_breakdown)
-- ---------------------------------------------------------------------------

create or replace function get_demographics_breakdown(p_cycle uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  target_cycle_id uuid;
  result          jsonb;
begin
  if not current_role_is('admin') then
    raise exception 'only administrators may view demographic breakdowns' using errcode = '42501';
  end if;

  if p_cycle is not null then
    select id into target_cycle_id from cycles where id = p_cycle;
  else
    select id into target_cycle_id from cycles where is_active limit 1;
  end if;

  if target_cycle_id is null then
    return jsonb_build_object(
      'ok', false,
      'error', 'No cycle found',
      'cycle_id', null,
      'total_applicants', 0,
      'total_demographics', 0,
      'by_stage', '{}'::jsonb
    );
  end if;

  select jsonb_build_object(
    'ok', true,
    'cycle_id', target_cycle_id,
    'total_applicants', (
      select count(*) from applications where cycle_id = target_cycle_id
    ),
    'total_demographics', (
      select count(distinct d.application_id)
      from demographics d
      join applications a on a.id = d.application_id
      where a.cycle_id = target_cycle_id
    ),
    'by_stage', (
      select jsonb_object_agg(
        st.stage_val,
        jsonb_build_object(
          'applicant_count', (
            select count(*) from applications a
            where a.cycle_id = target_cycle_id and a.stage = st.stage_val::stage
          ),
          'demographics_count', (
            select count(distinct d.application_id)
            from demographics d
            join applications a on a.id = d.application_id
            where a.cycle_id = target_cycle_id and a.stage = st.stage_val::stage
          ),
          'gender', coalesce((
            select jsonb_object_agg(sub.g, sub.cnt)
            from (
              select d.gender::text as g, count(*) as cnt
              from demographics d
              join applications a on a.id = d.application_id
              where a.cycle_id = target_cycle_id and a.stage = st.stage_val::stage
              group by d.gender
            ) sub
          ), '{}'::jsonb),
          'race_ethnicity', coalesce((
            select jsonb_object_agg(sub.r, sub.cnt)
            from (
              select unnest(d.race_ethnicity)::text as r, count(*) as cnt
              from demographics d
              join applications a on a.id = d.application_id
              where a.cycle_id = target_cycle_id and a.stage = st.stage_val::stage
              group by 1
            ) sub
          ), '{}'::jsonb),
          'first_gen', coalesce((
            select jsonb_object_agg(sub.fg, sub.cnt)
            from (
              select d.first_gen::text as fg, count(*) as cnt
              from demographics d
              join applications a on a.id = d.application_id
              where a.cycle_id = target_cycle_id and a.stage = st.stage_val::stage
              group by d.first_gen
            ) sub
          ), '{}'::jsonb),
          'school', coalesce((
            select jsonb_object_agg(sub.sc, sub.cnt)
            from (
              select d.school::text as sc, count(*) as cnt
              from demographics d
              join applications a on a.id = d.application_id
              where a.cycle_id = target_cycle_id and a.stage = st.stage_val::stage
              group by d.school
            ) sub
          ), '{}'::jsonb)
        )
      )
      from (
        select unnest(array[
          'application', 'coffee_chat', 'group_showcase', 'final_round', 'decision'
        ]) as stage_val
      ) st
    )
  ) into result;

  return result;
end;
$$;

revoke all on function get_demographics_breakdown(uuid) from public, anon;
grant execute on function get_demographics_breakdown(uuid) to authenticated;

create or replace function get_demographics_summary(p_cycle uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  return get_demographics_breakdown(p_cycle);
end;
$$;

revoke all on function get_demographics_summary(uuid) from public, anon;
grant execute on function get_demographics_summary(uuid) to authenticated;

commit;

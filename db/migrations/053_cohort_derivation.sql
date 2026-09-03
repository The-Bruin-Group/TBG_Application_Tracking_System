-- Migration 053: Normalize cohort/pool as a DB-authoritative pipeline

-- 1. Enum + column
create type grade_cohort as enum ('freshman','sophomore','junior_transfer','junior','senior');
alter table applications add column cohort grade_cohort;

-- 2. Derivation functions
create function derive_grade_cohort(p_standing standing, p_grad_year smallint, p_ref_year smallint)
returns grade_cohort language sql immutable as $$
  select case p_standing
    when 'freshman' then case when p_grad_year <= p_ref_year + 2
                              then 'junior_transfer'::grade_cohort
                              else 'freshman'::grade_cohort end
    when 'sophomore' then 'sophomore'::grade_cohort
    when 'junior'    then 'junior'::grade_cohort
    when 'senior'    then 'senior'::grade_cohort
  end;
$$;

create function derive_applicant_pool(p_cohort grade_cohort) returns applicant_pool
language sql immutable as $$
  select case when p_cohort='freshman' then 'freshman'::applicant_pool
              else 'sophomore_plus'::applicant_pool end;
$$;

-- 3. Backfill with USER triggers disabled
alter table applications disable trigger user;

do $$
declare
  r record;
begin
  for r in (
    with updated as (
      update applications a
      set cohort = derive_grade_cohort(a.standing, a.grad_year, c.year),
          pool   = derive_applicant_pool(derive_grade_cohort(a.standing, a.grad_year, c.year))
      from cycles c
      where c.id = a.cycle_id
      and a.pool is distinct from derive_applicant_pool(derive_grade_cohort(a.standing, a.grad_year, c.year))
      returning a.cycle_id
    )
    select c.name as cycle_name, count(*) as changed_count
    from updated u
    join cycles c on c.id = u.cycle_id
    group by c.name
  ) loop
    raise notice 'Backfill diagnostic: Cycle "%" had % rows whose pool changed. Run reset_pnm_groups + generate_pnm_groups for affected stages, and regenerate pairwise.', r.cycle_name, r.changed_count;
  end loop;

  -- Now update the rest to ensure cohort is populated
  update applications a
  set cohort = derive_grade_cohort(a.standing, a.grad_year, c.year)
  from cycles c
  where c.id = a.cycle_id
  and a.cohort is null;
end;
$$;

alter table applications enable trigger user;
alter table applications alter column cohort set not null;

-- 4. Derivation trigger
create function sync_application_cohort_pool() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_ref_year smallint;
  v_cohort grade_cohort;
begin
  if tg_op='UPDATE'
     and new.standing  is not distinct from old.standing
     and new.grad_year is not distinct from old.grad_year
     and new.cycle_id  is not distinct from old.cycle_id then
    return new;
  end if;
  select year into v_ref_year from cycles where id = new.cycle_id;
  v_cohort := derive_grade_cohort(new.standing, new.grad_year, v_ref_year);
  new.cohort := v_cohort;
  new.pool   := derive_applicant_pool(v_cohort);
  return new;
end;
$$;

-- Name MUST sort AFTER protect_application_stage_status_trg
create trigger sync_application_cohort_pool_trg
  before insert or update on applications
  for each row execute function sync_application_cohort_pool();

-- 5. Expose cohort on reviewer_applications view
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
  'Candidate ' || upper(right(a.id::text, 4)) as display_code,
  case when (current_role_is('admin') or reviewer_may_see_names(a.cycle_id)) then a.first_name else null end as first_name,
  case when (current_role_is('admin') or reviewer_may_see_names(a.cycle_id)) then a.last_name  else null end as last_name,
  case when (current_role_is('admin') or reviewer_may_see_names(a.cycle_id)) then a.full_name  else null end as full_name,
  case when (current_role_is('admin') or reviewer_may_see_names(a.cycle_id)) then a.email      else null end as email,
  case when (current_role_is('admin') or reviewer_may_see_names(a.cycle_id)) then a.phone      else null end as phone,
  (current_role_is('admin') or reviewer_may_see_names(a.cycle_id)) as names_visible,
  a.cohort
from applications a
where is_staff();

grant select on reviewer_applications to authenticated;

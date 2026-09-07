-- Migration: Phase 1 Optimizations
-- 1. Create the Custom Access Token Hook for Supabase Auth to inject user_role.
-- 2. Refactor reviewer_applications view to use a LEFT JOIN for performance.

-- 1. Custom Access Token Hook
create or replace function public.custom_access_token_hook(event jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
  declare
    claims jsonb;
    user_role public.role;
  begin
    -- Fetch the user role from the public.users table
    select role into user_role from public.users where id = (event->>'user_id')::uuid;
    claims := event->'claims';

    if claims->'app_metadata' is null then
      claims := jsonb_set(claims, '{app_metadata}', '{}'::jsonb);
    end if;

    if user_role is not null then
      -- Inject the role into app_metadata
      claims := jsonb_set(claims, '{app_metadata, user_role}', to_jsonb(user_role::text));
    else
      claims := jsonb_set(claims, '{app_metadata, user_role}', '"applicant"');
    end if;

    event := jsonb_set(event, '{claims}', claims);
    return event;
  end;
$$;

-- Grant permissions for Supabase Auth to execute the hook
grant usage on schema public to supabase_auth_admin;
grant execute on function public.custom_access_token_hook to supabase_auth_admin;
revoke execute on function public.custom_access_token_hook from authenticated, anon, public;

-- 2. Refactor reviewer_applications view
drop view if exists public.reviewer_applications;

create or replace view public.reviewer_applications with (security_barrier = true) as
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
  case when (current_role_is('admin') or c.current_stage <> 'application') then a.first_name else null end as first_name,
  case when (current_role_is('admin') or c.current_stage <> 'application') then a.last_name  else null end as last_name,
  case when (current_role_is('admin') or c.current_stage <> 'application') then a.full_name  else null end as full_name,
  case when (current_role_is('admin') or c.current_stage <> 'application') then a.email      else null end as email,
  case when (current_role_is('admin') or c.current_stage <> 'application') then a.phone      else null end as phone,
  (current_role_is('admin') or c.current_stage <> 'application') as names_visible,
  a.cohort
from applications a
left join cycles c on c.id = a.cycle_id
where is_staff();

grant select on public.reviewer_applications to authenticated;

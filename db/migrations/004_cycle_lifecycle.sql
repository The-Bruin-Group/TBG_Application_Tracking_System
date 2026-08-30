-- 004 — Creating, switching between, and working inside multiple cycles
--
-- Until now the app assumed one cycle forever: the importer wrote to whichever
-- row had is_active, and name-blinding read that same row. Neither survives a
-- second cycle, and neither lets an admin look back at last year.
--
-- Three changes:
--
--   1. `create_cycle()` — makes a cycle AND its written prompts. A cycle with no
--      questions silently drops every essay on import and gives the grading
--      screen nothing to score, so the two are created together or not at all.
--   2. `activate_cycle()` — moves the live flag atomically. A partial unique
--      index allows only one active cycle, so this cannot be two client calls.
--   3. Everything cycle-scoped now takes a cycle: the importer writes where you
--      tell it, and name-blinding follows the stage of the row's own cycle
--      rather than whichever cycle happens to be live.

begin;

-- ---------------------------------------------------------------------------
-- Name-blinding follows each application's own cycle
-- ---------------------------------------------------------------------------

-- The no-argument version still exists for the users_read policy, where the
-- question really is about the live cycle.
create or replace function reviewer_may_see_names(p_cycle uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select current_stage <> 'application' from cycles where id = p_cycle),
    false  -- unknown cycle: assume blind
  );
$$;

comment on function reviewer_may_see_names(uuid) is
  'False while that cycle is at its resume round. Per-cycle, so browsing a past cycle is not governed by the live one.';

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
  case when reviewer_may_see_names(a.cycle_id) then a.first_name end as first_name,
  case when reviewer_may_see_names(a.cycle_id) then a.last_name  end as last_name,
  case when reviewer_may_see_names(a.cycle_id) then a.full_name  end as full_name,
  case when reviewer_may_see_names(a.cycle_id) then a.email      end as email,
  case when reviewer_may_see_names(a.cycle_id) then a.phone      end as phone,
  reviewer_may_see_names(a.cycle_id) as names_visible
from applications a
where is_staff();

grant select on reviewer_applications to authenticated;

-- ---------------------------------------------------------------------------
-- Everyone signed in can see which cycles exist
-- ---------------------------------------------------------------------------

-- Applicants need the name and dates of the cycle they applied to; the list is
-- not sensitive. Writes stay admin-only via the existing cycles_admin_write.
drop policy if exists cycles_read on cycles;
create policy cycles_read on cycles for select
  using (auth.uid() is not null);

-- ---------------------------------------------------------------------------
-- Create a cycle, with its prompts
-- ---------------------------------------------------------------------------

create or replace function create_cycle(
  p_name                  text,
  p_season                season,
  p_year                  smallint,
  p_applications_open_at  timestamptz,
  p_applications_close_at timestamptz,
  p_target_class_size     smallint,
  p_decisions_release_at  timestamptz default null,
  p_activate              boolean default false,
  p_copy_questions_from   uuid default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  new_id     uuid;
  source     uuid;
  copied     integer := 0;
begin
  if not current_role_is('admin') then
    raise exception 'only an admin may create a cycle' using errcode = '42501';
  end if;

  if coalesce(trim(p_name), '') = '' then
    raise exception 'The cycle needs a name.' using errcode = '22000';
  end if;

  if p_applications_close_at <= p_applications_open_at then
    raise exception 'Applications must close after they open.' using errcode = '22000';
  end if;

  if p_target_class_size <= 0 then
    raise exception 'Target class size must be at least 1.' using errcode = '22000';
  end if;

  if exists (select 1 from cycles where season = p_season and year = p_year) then
    raise exception 'A % % cycle already exists.', p_season, p_year using errcode = '23505';
  end if;

  insert into cycles (
    name, season, year, current_stage,
    applications_open_at, applications_close_at,
    round_started_at, round_ends_at, decisions_release_at,
    target_class_size, is_active
  ) values (
    trim(p_name), p_season, p_year, 'application',
    p_applications_open_at, p_applications_close_at,
    p_applications_open_at, p_applications_close_at, p_decisions_release_at,
    p_target_class_size, false
  )
  returning id into new_id;

  -- Prompts: copy the ones given, else the most recent cycle's, else defaults.
  source := coalesce(
    p_copy_questions_from,
    (select c.id from cycles c
      where c.id <> new_id and exists (select 1 from questions q where q.cycle_id = c.id)
      order by c.year desc, c.created_at desc
      limit 1)
  );

  if source is not null then
    insert into questions (cycle_id, key, position, prompt, help_text, is_scored, is_required, word_limit)
    select new_id, key, position, prompt, help_text, is_scored, is_required, word_limit
    from questions where cycle_id = source;
    get diagnostics copied = row_count;
  end if;

  if copied = 0 then
    insert into questions (cycle_id, key, position, prompt, is_scored, is_required, word_limit) values
      (new_id, 'why_tbg', 0, 'Why The Bruin Group?', true, true, 250),
      (new_id, 'why_consulting', 1, 'Why Consulting?', true, true, 250),
      (new_id, 'fun', 2, 'Tell us something about you that would not show up on a resume.', false, false, 150),
      (new_id, 'additional_comments', 3, 'Anything else you would like us to know?', false, false, 200);
    copied := 4;
  end if;

  if p_activate then
    update cycles set is_active = false where is_active and id <> new_id;
    update cycles set is_active = true where id = new_id;
  end if;

  return jsonb_build_object(
    'id', new_id,
    'questions_created', copied,
    'copied_from', source,
    'activated', p_activate
  );
end;
$$;

revoke all on function create_cycle(text, season, smallint, timestamptz, timestamptz, smallint, timestamptz, boolean, uuid) from public, anon;
grant execute on function create_cycle(text, season, smallint, timestamptz, timestamptz, smallint, timestamptz, boolean, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Switch which cycle is live
-- ---------------------------------------------------------------------------

-- One statement, one transaction. Two client calls would trip the single-active
-- unique index in between, or leave no active cycle if the second one failed.
create or replace function activate_cycle(p_cycle uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') then
    raise exception 'only an admin may change the active cycle' using errcode = '42501';
  end if;

  if not exists (select 1 from cycles where id = p_cycle) then
    raise exception 'No such cycle.' using errcode = '22000';
  end if;

  update cycles set is_active = false where is_active and id <> p_cycle;
  update cycles set is_active = true where id = p_cycle;

  return jsonb_build_object('id', p_cycle, 'active', true);
end;
$$;

revoke all on function activate_cycle(uuid) from public, anon;
grant execute on function activate_cycle(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Import into a named cycle
-- ---------------------------------------------------------------------------

-- The two-argument version is dropped rather than kept alongside: leaving both
-- makes a two-argument call ambiguous to PostgREST.
drop function if exists import_applications(jsonb, boolean);

create or replace function import_applications(
  rows jsonb,
  dry_run boolean default true,
  p_cycle uuid default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  target_cycle uuid;
  r            jsonb;
  idx          integer := 0;
  errors       jsonb := '[]'::jsonb;
  created      integer := 0;
  updated      integer := 0;
  email_seen   text[] := '{}';
  v_email      text;
  v_grad       integer;
  v_gpa        numeric;
  existing     uuid;
  app_id       uuid;
  q            record;
  answer       text;
  ref_year     integer;
begin
  if not current_role_is('admin') then
    raise exception 'only an admin may import applications' using errcode = '42501';
  end if;

  target_cycle := coalesce(p_cycle, (select id from cycles where is_active limit 1));
  if target_cycle is null then
    raise exception 'No cycle to import into. Create one first.' using errcode = '22000';
  end if;

  -- Standing and pool are relative to the cycle's own year, not today's date —
  -- otherwise importing last year's roster misclassifies everyone.
  select year into ref_year from cycles where id = target_cycle;

  if jsonb_typeof(rows) <> 'array' then
    raise exception 'rows must be a json array' using errcode = '22000';
  end if;

  for r in select * from jsonb_array_elements(rows) loop
    idx := idx + 1;

    v_email := lower(trim(coalesce(r ->> 'email', '')));
    if v_email = '' then
      errors := errors || jsonb_build_object('row', idx, 'field', 'email', 'message', 'Email is required');
    elsif v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
      errors := errors || jsonb_build_object('row', idx, 'field', 'email', 'message', format('"%s" is not an email address', v_email));
    elsif v_email = any(email_seen) then
      errors := errors || jsonb_build_object('row', idx, 'field', 'email', 'message', format('"%s" appears more than once in this file', v_email));
    else
      email_seen := email_seen || v_email;
    end if;

    if coalesce(trim(r ->> 'first_name'), '') = '' then
      errors := errors || jsonb_build_object('row', idx, 'field', 'first_name', 'message', 'First name is required');
    end if;
    if coalesce(trim(r ->> 'last_name'), '') = '' then
      errors := errors || jsonb_build_object('row', idx, 'field', 'last_name', 'message', 'Last name is required');
    end if;

    begin
      v_grad := (r ->> 'grad_year')::integer;
      if v_grad < 2000 or v_grad > 2100 then
        errors := errors || jsonb_build_object('row', idx, 'field', 'grad_year', 'message', format('"%s" is not a graduation year', r ->> 'grad_year'));
      end if;
    exception when others then
      errors := errors || jsonb_build_object('row', idx, 'field', 'grad_year', 'message', format('"%s" is not a number', coalesce(r ->> 'grad_year', '')));
    end;

    begin
      v_gpa := (r ->> 'gpa')::numeric;
      if v_gpa < 0 or v_gpa > 4.3 then
        errors := errors || jsonb_build_object('row', idx, 'field', 'gpa', 'message', format('GPA %s is outside 0.00-4.30', v_gpa));
      end if;
    exception when others then
      errors := errors || jsonb_build_object('row', idx, 'field', 'gpa', 'message', format('"%s" is not a number', coalesce(r ->> 'gpa', '')));
    end;

    if coalesce(trim(r ->> 'majors'), '') = '' then
      errors := errors || jsonb_build_object('row', idx, 'field', 'majors', 'message', 'Major is required');
    end if;

    if (r ->> 'standing') is not null
       and (r ->> 'standing') not in ('freshman', 'sophomore', 'junior', 'senior') then
      errors := errors || jsonb_build_object('row', idx, 'field', 'standing', 'message', format('"%s" is not a standing', r ->> 'standing'));
    end if;
  end loop;

  if jsonb_array_length(errors) > 0 then
    return jsonb_build_object('ok', false, 'dry_run', dry_run, 'created', 0, 'updated', 0, 'errors', errors);
  end if;

  for r in select * from jsonb_array_elements(rows) loop
    v_email := lower(trim(r ->> 'email'));
    if exists (select 1 from applications a where a.cycle_id = target_cycle and lower(a.email) = v_email) then
      updated := updated + 1;
    else
      created := created + 1;
    end if;
  end loop;

  if dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'created', created, 'updated', updated, 'errors', '[]'::jsonb);
  end if;

  for r in select * from jsonb_array_elements(rows) loop
    v_email := lower(trim(r ->> 'email'));
    v_grad  := (r ->> 'grad_year')::integer;

    select a.id into existing
    from applications a
    where a.cycle_id = target_cycle and lower(a.email) = v_email;

    insert into applications (
      id, cycle_id, applicant_id, first_name, middle_name, last_name, email, phone,
      grad_year, standing, pool, majors, minor, gpa, gpa_type, hear_about,
      stage, status, submitted_at
    ) values (
      coalesce(existing, gen_random_uuid()),
      target_cycle,
      (select u.id from users u where u.email = v_email),
      trim(r ->> 'first_name'),
      nullif(trim(coalesce(r ->> 'middle_name', '')), ''),
      trim(r ->> 'last_name'),
      v_email,
      nullif(trim(coalesce(r ->> 'phone', '')), ''),
      v_grad,
      coalesce((r ->> 'standing')::standing,
               case
                 when v_grad - ref_year >= 4 then 'freshman'::standing
                 when v_grad - ref_year = 3 then 'sophomore'::standing
                 when v_grad - ref_year = 2 then 'junior'::standing
                 else 'senior'::standing
               end),
      case when v_grad - ref_year >= 4 then 'freshman'::applicant_pool
           else 'sophomore_plus'::applicant_pool end,
      trim(r ->> 'majors'),
      nullif(trim(coalesce(r ->> 'minor', '')), ''),
      (r ->> 'gpa')::numeric,
      coalesce((r ->> 'gpa_type')::gpa_type, 'college'::gpa_type),
      '{}'::hear_about[],
      'application'::stage,
      'in_progress'::application_status,
      coalesce((r ->> 'submitted_at')::timestamptz, now())
    )
    on conflict (id) do update set
      first_name  = excluded.first_name,
      middle_name = excluded.middle_name,
      last_name   = excluded.last_name,
      phone       = excluded.phone,
      grad_year   = excluded.grad_year,
      standing    = excluded.standing,
      pool        = excluded.pool,
      majors      = excluded.majors,
      minor       = excluded.minor,
      gpa         = excluded.gpa,
      gpa_type    = excluded.gpa_type
    returning id into app_id;

    for q in select id, key from questions where cycle_id = target_cycle loop
      answer := trim(coalesce(r ->> q.key, ''));
      continue when answer = '';

      insert into application_responses (application_id, question_id, answer, word_count)
      values (app_id, q.id, answer, array_length(regexp_split_to_array(answer, '\s+'), 1))
      on conflict (application_id, question_id) do update set
        answer = excluded.answer,
        word_count = excluded.word_count,
        updated_at = now();
    end loop;
  end loop;

  return jsonb_build_object('ok', true, 'dry_run', false, 'created', created, 'updated', updated, 'errors', '[]'::jsonb);
end;
$$;

revoke all on function import_applications(jsonb, boolean, uuid) from public, anon;
grant execute on function import_applications(jsonb, boolean, uuid) to authenticated;

commit;

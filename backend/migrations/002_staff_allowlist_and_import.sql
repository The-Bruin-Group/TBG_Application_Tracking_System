-- 002 — Staff allowlist, unlinked applications, and spreadsheet import
--
-- Three related changes:
--
--   1. `staff_allowlist` decides who becomes a member or admin. Signing up can
--      never grant staff by itself, so a UCLA student who finds the URL gets an
--      applicant account and sees nothing but their own (nonexistent) file.
--   2. `applications.applicant_id` becomes nullable, because the first round of
--      applicants arrives from a spreadsheet with no accounts behind it. If one
--      of them later signs up with the same email, the row links itself.
--   3. `import_applications()` takes parsed spreadsheet rows and writes them in
--      one transaction — validated first, so a bad column mapping fails whole
--      rather than leaving half a cohort in the database.

begin;

-- ---------------------------------------------------------------------------
-- Who is allowed to be staff
-- ---------------------------------------------------------------------------

create table if not exists staff_allowlist (
  email      citext primary key,
  role       role not null default 'member',
  full_name  text,
  invited_by uuid references users(id) on delete set null,
  invited_at timestamptz not null default now(),
  claimed_at timestamptz,
  note       text,
  constraint staff_allowlist_role_check check (role in ('admin', 'member'))
);

comment on table staff_allowlist is
  'Emails permitted to hold a staff role. Consulted by handle_new_user() at signup.';

alter table staff_allowlist enable row level security;

create policy staff_allowlist_admin_read on staff_allowlist for select
  using (current_role_is('admin'));

create policy staff_allowlist_admin_write on staff_allowlist for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

-- ---------------------------------------------------------------------------
-- Applications can exist before their applicant does
-- ---------------------------------------------------------------------------

alter table applications alter column applicant_id drop not null;

-- Imports match on email, so it has to be unique within a cycle. This is also
-- what makes re-importing a corrected spreadsheet an update rather than a
-- duplicate.
create unique index if not exists applications_cycle_email_idx
  on applications (cycle_id, lower(email));

-- ---------------------------------------------------------------------------
-- Signup: assign role from the allowlist, and claim any imported application
-- ---------------------------------------------------------------------------

create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  allowed_role role;
  first_name   text := coalesce(new.raw_user_meta_data ->> 'first_name', '');
  last_name    text := coalesce(new.raw_user_meta_data ->> 'last_name', '');
begin
  -- Staff roles come only from the allowlist. Anything a client puts in the
  -- signup metadata is ignored, so `role: 'admin'` in a crafted request does
  -- nothing.
  select a.role into allowed_role
  from staff_allowlist a
  where a.email = new.email;

  -- Fall back to the allowlist's name if the signup form did not collect one.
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

  -- An application imported from the spreadsheet has no account attached. When
  -- its owner signs up with the same address, hand it over. Supabase's email
  -- confirmation is what makes this safe — see db/README.md.
  update applications
     set applicant_id = new.id
   where applicant_id is null
     and lower(email) = lower(new.email::text)
     and cycle_id = (select id from cycles where is_active limit 1);

  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Spreadsheet import
-- ---------------------------------------------------------------------------

-- Takes an array of row objects keyed by the application's own column names.
-- Validates everything first and writes nothing unless every row passes, so a
-- mis-mapped column cannot leave a half-imported cohort behind.
--
-- Returns { ok, created, updated, dry_run, errors: [{ row, field, message }] }.
create or replace function import_applications(rows jsonb, dry_run boolean default true)
returns jsonb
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
begin
  if not current_role_is('admin') then
    raise exception 'only an admin may import applications' using errcode = '42501';
  end if;

  select id into target_cycle from cycles where is_active limit 1;
  if target_cycle is null then
    raise exception 'no active cycle to import into' using errcode = '22000';
  end if;

  if jsonb_typeof(rows) <> 'array' then
    raise exception 'rows must be a json array' using errcode = '22000';
  end if;

  -- ---- pass 1: validate ---------------------------------------------------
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

  -- ---- count what would happen, for the preview ---------------------------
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

  -- ---- pass 2: write ------------------------------------------------------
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
                 when v_grad - extract(year from now())::int >= 4 then 'freshman'::standing
                 when v_grad - extract(year from now())::int = 3 then 'sophomore'::standing
                 when v_grad - extract(year from now())::int = 2 then 'junior'::standing
                 else 'senior'::standing
               end),
      case when v_grad >= extract(year from now())::int + 4 then 'freshman'::applicant_pool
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

    -- Written answers, keyed by question. A blank cell clears nothing; it just
    -- is not written, so a partial re-import cannot wipe an essay.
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

revoke all on function import_applications(jsonb, boolean) from public, anon;
grant execute on function import_applications(jsonb, boolean) to authenticated;

commit;

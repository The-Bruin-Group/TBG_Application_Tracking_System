-- Migration 008: Google Form real-time webhook sync
--
-- Enables real-time application ingestion from Google Forms via Google Apps Script.
-- Authenticates using a cycle webhook secret, parses Google Form response keys
-- with fuzzy keyword matching, validates fields, and upserts into applications,
-- application_responses, documents, and application_events.

-- ---------------------------------------------------------------------------
-- 1. Add webhook_secret to cycles table
-- ---------------------------------------------------------------------------

alter table cycles
  add column if not exists webhook_secret text not null default encode(gen_random_bytes(16), 'hex');

comment on column cycles.webhook_secret is
  'Secret token passed by Google Apps Script webhook to authorize form submissions.';

-- ---------------------------------------------------------------------------
-- 2. Helper function to get or generate webhook config (Admin only)
-- ---------------------------------------------------------------------------

create or replace function get_google_form_sync_config(p_cycle uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  target_cycle record;
begin
  if not is_staff() then
    raise exception 'only club staff may view sync configuration' using errcode = '42501';
  end if;

  if p_cycle is not null then
    select id, name, webhook_secret, is_active, year into target_cycle
    from cycles where id = p_cycle;
  else
    select id, name, webhook_secret, is_active, year into target_cycle
    from cycles where is_active limit 1;
  end if;

  if target_cycle.id is null then
    return jsonb_build_object('ok', false, 'error', 'No cycle found');
  end if;

  return jsonb_build_object(
    'ok', true,
    'cycle_id', target_cycle.id,
    'cycle_name', target_cycle.name,
    'is_active', target_cycle.is_active,
    'webhook_secret', target_cycle.webhook_secret
  );
end;
$$;

revoke all on function get_google_form_sync_config(uuid) from public, anon;
grant execute on function get_google_form_sync_config(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Function to regenerate a cycle's webhook secret (Admin only)
-- ---------------------------------------------------------------------------

create or replace function rotate_cycle_webhook_secret(p_cycle uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  new_secret text;
begin
  if not current_role_is('admin') then
    raise exception 'only admins may rotate webhook secrets' using errcode = '42501';
  end if;

  new_secret := encode(gen_random_bytes(16), 'hex');

  update cycles
  set webhook_secret = new_secret
  where id = p_cycle;

  if not found then
    raise exception 'cycle not found' using errcode = '22000';
  end if;

  return jsonb_build_object('ok', true, 'cycle_id', p_cycle, 'webhook_secret', new_secret);
end;
$$;

revoke all on function rotate_cycle_webhook_secret(uuid) from public, anon;
grant execute on function rotate_cycle_webhook_secret(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Google Form Ingestion RPC
-- ---------------------------------------------------------------------------

create or replace function sync_form_submission(
  payload jsonb,
  p_secret text default null,
  p_cycle uuid default null
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  target_cycle record;
  k            text;
  v            text;
  norm_k       text;
  
  -- Extracted core fields
  v_first_name   text := '';
  v_middle_name  text := null;
  v_last_name    text := '';
  v_email        text := '';
  v_phone        text := null;
  v_grad_year    integer := null;
  v_standing     text := null;
  v_majors       text := '';
  v_minor        text := null;
  v_gpa          numeric := null;
  v_gpa_type     text := null;
  v_hear_about   text[] := '{}';
  
  -- Extracted documents & essays
  v_resume_url               text := null;
  v_name_blocked_resume_url  text := null;
  v_headshot_url             text := null;
  v_why_tbg                  text := null;
  v_why_consulting           text := null;
  v_fun                      text := null;
  v_additional_comments      text := null;
  
  -- Demographics (optional)
  v_gender       text := null;
  v_race         text := null;
  v_first_gen    text := null;
  v_school       text := null;
  
  -- Internal variables
  existing_app   uuid;
  app_id         uuid;
  action_type    text := 'created';
  q              record;
  ans            text;
  warnings       text[] := '{}';
  ref_year       integer;
  clean_gpa      text;
  clean_grad     text;
begin
  -- ---- 1. Authenticate Request --------------------------------------------
  -- Either caller has an active admin/staff JWT session OR provides a matching webhook_secret
  if p_cycle is not null then
    select id, name, season, year, webhook_secret into target_cycle
    from cycles where id = p_cycle;
  else
    select id, name, season, year, webhook_secret into target_cycle
    from cycles where is_active limit 1;
  end if;

  if target_cycle.id is null then
    return jsonb_build_object('ok', false, 'error', 'No recruitment cycle found to sync into.');
  end if;

  if not is_staff() then
    if p_secret is null or p_secret <> target_cycle.webhook_secret then
      return jsonb_build_object('ok', false, 'error', 'Unauthorized: invalid or missing webhook secret.');
    end if;
  end if;

  if payload is null or jsonb_typeof(payload) <> 'object' then
    return jsonb_build_object('ok', false, 'error', 'Invalid payload: must be a JSON object.');
  end if;

  ref_year := target_cycle.year;

  -- ---- 2. Fuzzy Field Extraction -----------------------------------------
  -- Loop over all keys in the payload to match both standard keys and Google Form question titles
  for k in select jsonb_object_keys(payload) loop
    v := trim(coalesce(payload ->> k, ''));
    if v = '' then
      continue;
    end if;
    norm_k := lower(trim(k));
    
    -- Email
    if norm_k = 'email' or (norm_k like '%email%' or norm_k like '%e-mail%') then
      if v_email = '' then v_email := lower(v); end if;
    
    -- First Name
    elsif norm_k = 'first_name' or (norm_k like '%first%name%' or norm_k like '%firstname%' or norm_k = 'first') then
      if v_first_name = '' then v_first_name := v; end if;
      
    -- Last Name
    elsif norm_k = 'last_name' or (norm_k like '%last%name%' or norm_k like '%lastname%' or norm_k like '%surname%' or norm_k = 'last') then
      if v_last_name = '' then v_last_name := v; end if;
      
    -- Middle Name
    elsif norm_k = 'middle_name' or norm_k like '%middle%name%' or norm_k = 'middle' then
      if v_middle_name is null then v_middle_name := v; end if;

    -- Full Name (fallback if form asks for full name in a single question)
    elsif (norm_k = 'full_name' or norm_k = 'name' or norm_k like '%full%name%') and v_first_name = '' and v_last_name = '' then
      v_first_name := split_part(v, ' ', 1);
      v_last_name := nullif(trim(substr(v, length(v_first_name) + 1)), '');
      if v_last_name is null then v_last_name := v_first_name; end if;

    -- Phone
    elsif norm_k = 'phone' or norm_k like '%phone%' or norm_k like '%mobile%' or norm_k like '%cell%' then
      if v_phone is null then v_phone := v; end if;

    -- Graduation Year
    elsif norm_k = 'grad_year' or norm_k like '%grad%year%' or norm_k like '%graduation%' or norm_k like '%class of%' then
      if v_grad_year is null then
        clean_grad := substring(v from '[0-9]{4}');
        if clean_grad is not null then
          v_grad_year := clean_grad::integer;
        end if;
      end if;

    -- Academic Standing
    elsif norm_k = 'standing' or norm_k like '%standing%' or norm_k like '%year in school%' then
      if v_standing is null then
        if norm_k like '%freshman%' or lower(v) like '%freshman%' or lower(v) like '%1st%' then v_standing := 'freshman';
        elsif norm_k like '%sophomore%' or lower(v) like '%sophomore%' or lower(v) like '%2nd%' then v_standing := 'sophomore';
        elsif norm_k like '%junior%' or lower(v) like '%junior%' or lower(v) like '%3rd%' then v_standing := 'junior';
        elsif norm_k like '%senior%' or lower(v) like '%senior%' or lower(v) like '%4th%' then v_standing := 'senior';
        end if;
      end if;

    -- Major(s)
    elsif norm_k = 'majors' or norm_k = 'major' or norm_k like '%major%' or norm_k like '%field of study%' or norm_k like '%course of study%' then
      if v_majors = '' then v_majors := v; end if;

    -- Minor
    elsif norm_k = 'minor' or norm_k like '%minor%' then
      if v_minor is null then v_minor := v; end if;

    -- GPA
    elsif norm_k = 'gpa' or norm_k like '%gpa%' or norm_k like '%grade point%' then
      if v_gpa is null then
        clean_gpa := substring(v from '[0-9]+\.?[0-9]*');
        if clean_gpa is not null then
          begin
            v_gpa := clean_gpa::numeric;
          exception when others then
            v_gpa := null;
          end;
        end if;
      end if;

    -- GPA Type
    elsif norm_k = 'gpa_type' or norm_k like '%gpa%type%' then
      if lower(v) like '%high%school%' or lower(v) like '%hs%' then
        v_gpa_type := 'high_school';
      else
        v_gpa_type := 'college';
      end if;

    -- Resume URL (Google Drive link or storage link)
    elsif (norm_k like '%resume%' or norm_k like '%cv%') and not (norm_k like '%blind%' or norm_k like '%block%' or norm_k like '%redact%') then
      if v_resume_url is null and (v like 'http://%' or v like 'https://%') then
        v_resume_url := v;
      end if;

    -- Redacted / Name-blind Resume URL
    elsif (norm_k like '%resume%' or norm_k like '%cv%') and (norm_k like '%blind%' or norm_k like '%block%' or norm_k like '%redact%') then
      if v_name_blocked_resume_url is null and (v like 'http://%' or v like 'https://%') then
        v_name_blocked_resume_url := v;
      end if;

    -- Headshot URL
    elsif norm_k like '%headshot%' or norm_k like '%photo%' or norm_k like '%picture%' then
      if v_headshot_url is null and (v like 'http://%' or v like 'https://%') then
        v_headshot_url := v;
      end if;

    -- Why TBG
    elsif norm_k = 'why_tbg' or norm_k like '%why%tbg%' or norm_k like '%why%bruin%group%' then
      if v_why_tbg is null then v_why_tbg := v; end if;

    -- Why Consulting
    elsif norm_k = 'why_consulting' or norm_k like '%why%consulting%' then
      if v_why_consulting is null then v_why_consulting := v; end if;

    -- Fun Question
    elsif norm_k = 'fun' or norm_k like '%fun%' or norm_k like '%not on%resume%' or norm_k like '%about you%' then
      if v_fun is null then v_fun := v; end if;

    -- Additional Comments
    elsif norm_k = 'additional_comments' or norm_k like '%additional%' or norm_k like '%anything else%' or norm_k like '%comments%' then
      if v_additional_comments is null then v_additional_comments := v; end if;

    -- Gender (Demographics)
    elsif norm_k like '%gender%' or norm_k like '%pronoun%' then
      v_gender := lower(v);

    -- Race/Ethnicity (Demographics)
    elsif norm_k like '%race%' or norm_k like '%ethnicity%' then
      v_race := lower(v);

    -- First Gen (Demographics)
    elsif norm_k like '%first%gen%' or norm_k like '%first-generation%' then
      v_first_gen := lower(v);

    -- School (Demographics)
    elsif norm_k like '%school%' or norm_k like '%college of%' then
      v_school := lower(v);
    end if;
  end loop;

  -- ---- 3. Validate Required Fields ---------------------------------------
  if v_email = '' then
    return jsonb_build_object('ok', false, 'error', 'Email address could not be found in form submission.');
  end if;

  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    return jsonb_build_object('ok', false, 'error', format('Invalid email format: "%s"', v_email));
  end if;

  if v_first_name = '' then
    v_first_name := split_part(v_email, '@', 1);
    warnings := warnings || 'First name not found; defaulted from email.';
  end if;

  if v_last_name = '' then
    v_last_name := 'Applicant';
    warnings := warnings || 'Last name not found; defaulted to "Applicant".';
  end if;

  if v_grad_year is null then
    v_grad_year := ref_year + 4;
    warnings := warnings || format('Graduation year not found; defaulted to %s.', v_grad_year);
  end if;

  if v_majors = '' then
    v_majors := 'Undeclared';
    warnings := warnings || 'Major not found; defaulted to "Undeclared".';
  end if;

  if v_gpa is null then
    v_gpa := 3.50;
    warnings := warnings || 'GPA not found; defaulted to 3.50.';
  end if;

  if v_gpa < 0 or v_gpa > 4.3 then
    v_gpa := 4.00;
    warnings := warnings || 'GPA was outside standard 0.00-4.30 range; clamped to 4.00.';
  end if;

  -- Calculate standing & pool relative to cycle year
  if v_standing is null then
    v_standing := case
      when v_grad_year - ref_year >= 4 then 'freshman'
      when v_grad_year - ref_year = 3 then 'sophomore'
      when v_grad_year - ref_year = 2 then 'junior'
      else 'senior'
    end;
  end if;

  if v_gpa_type is null then
    v_gpa_type := case when v_standing = 'freshman' and target_cycle.season = 'fall' then 'high_school' else 'college' end;
  end if;

  -- ---- 4. Upsert Application Record --------------------------------------
  select a.id into existing_app
  from applications a
  where a.cycle_id = target_cycle.id and lower(a.email) = v_email;

  if existing_app is not null then
    action_type := 'updated';
  end if;

  insert into applications (
    id, cycle_id, applicant_id, first_name, middle_name, last_name, email, phone,
    grad_year, standing, pool, majors, minor, gpa, gpa_type, hear_about,
    stage, status, submitted_at
  ) values (
    coalesce(existing_app, gen_random_uuid()),
    target_cycle.id,
    (select u.id from users u where u.email = v_email),
    v_first_name,
    v_middle_name,
    v_last_name,
    v_email,
    v_phone,
    v_grad_year,
    v_standing::standing,
    case when v_grad_year - ref_year >= 4 then 'freshman'::applicant_pool else 'sophomore_plus'::applicant_pool end,
    v_majors,
    v_minor,
    v_gpa,
    v_gpa_type::gpa_type,
    v_hear_about::hear_about[],
    'application'::stage,
    'in_progress'::application_status,
    now()
  )
  on conflict (id) do update set
    first_name  = excluded.first_name,
    middle_name = coalesce(excluded.middle_name, applications.middle_name),
    last_name   = excluded.last_name,
    phone       = coalesce(excluded.phone, applications.phone),
    grad_year   = excluded.grad_year,
    standing    = excluded.standing,
    pool        = excluded.pool,
    majors      = excluded.majors,
    minor       = coalesce(excluded.minor, applications.minor),
    gpa         = excluded.gpa,
    gpa_type    = excluded.gpa_type,
    updated_at  = now()
  returning id into app_id;

  -- ---- 5. Upsert Written Responses ---------------------------------------
  for q in select id, key, prompt from questions where cycle_id = target_cycle.id loop
    ans := null;

    -- Check direct key
    if q.key = 'why_tbg' and v_why_tbg is not null then ans := v_why_tbg;
    elsif q.key = 'why_consulting' and v_why_consulting is not null then ans := v_why_consulting;
    elsif q.key = 'fun' and v_fun is not null then ans := v_fun;
    elsif q.key = 'additional_comments' and v_additional_comments is not null then ans := v_additional_comments;
    elsif payload ->> q.key is not null and trim(payload ->> q.key) <> '' then ans := trim(payload ->> q.key);
    end if;

    -- If still null, search payload keys for question prompt words
    if ans is null then
      for k in select jsonb_object_keys(payload) loop
        if lower(k) like '%' || lower(q.key) || '%' then
          ans := trim(coalesce(payload ->> k, ''));
          exit;
        end if;
      end loop;
    end if;

    if ans is not null and ans <> '' then
      insert into application_responses (application_id, question_id, answer, word_count, updated_at)
      values (app_id, q.id, ans, array_length(regexp_split_to_array(ans, '\s+'), 1), now())
      on conflict (application_id, question_id) do update set
        answer = excluded.answer,
        word_count = excluded.word_count,
        updated_at = now();
    end if;
  end loop;

  -- ---- 6. Upsert Documents (Google Drive Resume / Headshot) ---------------
  if v_resume_url is not null and v_resume_url <> '' then
    insert into documents (
      application_id, kind, storage_path, filename, content_type, byte_size, uploaded_at
    ) values (
      app_id,
      'resume'::document_kind,
      v_resume_url,
      'Resume (Google Drive)',
      'application/pdf',
      1,
      now()
    )
    on conflict (application_id, kind) do update set
      storage_path = excluded.storage_path,
      uploaded_at = now();
  end if;

  if v_name_blocked_resume_url is not null and v_name_blocked_resume_url <> '' then
    insert into documents (
      application_id, kind, storage_path, filename, content_type, byte_size, uploaded_at
    ) values (
      app_id,
      'name_blocked_resume'::document_kind,
      v_name_blocked_resume_url,
      'Redacted Resume (Google Drive)',
      'application/pdf',
      1,
      now()
    )
    on conflict (application_id, kind) do update set
      storage_path = excluded.storage_path,
      uploaded_at = now();
  end if;

  if v_headshot_url is not null and v_headshot_url <> '' then
    insert into documents (
      application_id, kind, storage_path, filename, content_type, byte_size, uploaded_at
    ) values (
      app_id,
      'headshot'::document_kind,
      v_headshot_url,
      'Headshot (Google Drive)',
      'image/jpeg',
      1,
      now()
    )
    on conflict (application_id, kind) do update set
      storage_path = excluded.storage_path,
      uploaded_at = now();
  end if;

  -- ---- 7. Log Application Event ------------------------------------------
  insert into application_events (
    application_id, actor_id, from_stage, to_stage, from_status, to_status, note
  ) values (
    app_id,
    null,
    null,
    'application'::stage,
    null,
    'in_progress'::application_status,
    format('Synced via Google Forms (%s)', action_type)
  );

  return jsonb_build_object(
    'ok', true,
    'action', action_type,
    'application_id', app_id,
    'email', v_email,
    'name', v_first_name || ' ' || v_last_name,
    'cycle_id', target_cycle.id,
    'cycle_name', target_cycle.name,
    'warnings', warnings
  );
end;
$$;

revoke all on function sync_form_submission(jsonb, text, uuid) from public;
grant execute on function sync_form_submission(jsonb, text, uuid) to anon, authenticated;

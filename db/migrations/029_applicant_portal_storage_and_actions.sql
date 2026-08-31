-- 029 — Applicant Portal Self-Service Actions & Safety RPCs
--
-- Provides security-definer functions for applicant self-service lifecycle actions:
-- 1. `withdraw_my_application`: Allows candidates to safely withdraw their own
--    application with an atomic audit event, without weakening the stage/status
--    protection trigger on the `applications` table.
-- 2. `update_my_contact_info`: Allows candidates to correct email and phone
--    number on their application before decisions are released.

begin;

-- ---------------------------------------------------------------------------
-- 1. Applicant Withdrawal RPC
-- ---------------------------------------------------------------------------

create or replace function withdraw_my_application(
  p_cycle uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_app_id uuid;
  v_from_stage stage;
  v_from_status application_status;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  -- Find applicant's application in this cycle
  select id, stage, status
  into v_app_id, v_from_stage, v_from_status
  from applications
  where cycle_id = p_cycle and applicant_id = auth.uid();

  if v_app_id is null then
    raise exception 'application not found for this cycle' using errcode = 'P0002';
  end if;

  if v_from_status = 'withdrawn' then
    return jsonb_build_object('ok', true, 'application_id', v_app_id, 'status', 'withdrawn', 'already_withdrawn', true);
  end if;

  -- Update application status to withdrawn
  update applications
  set status = 'withdrawn',
      updated_at = now()
  where id = v_app_id;

  -- Atomic audit event log
  insert into application_events (
    application_id,
    actor_id,
    from_stage,
    to_stage,
    from_status,
    to_status,
    note
  ) values (
    v_app_id,
    auth.uid(),
    v_from_stage,
    v_from_stage,
    v_from_status,
    'withdrawn',
    coalesce(nullif(trim(p_reason), ''), 'Application withdrawn by candidate')
  );

  return jsonb_build_object(
    'ok', true,
    'application_id', v_app_id,
    'status', 'withdrawn'
  );
end;
$$;

grant execute on function withdraw_my_application(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Applicant Contact Info Update RPC
-- ---------------------------------------------------------------------------

create or replace function update_my_contact_info(
  p_application uuid,
  p_email citext,
  p_phone text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_applicant_id uuid;
  v_status application_status;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  select applicant_id, status
  into v_applicant_id, v_status
  from applications
  where id = p_application;

  if v_applicant_id is null then
    raise exception 'application not found' using errcode = 'P0002';
  end if;

  if v_applicant_id <> auth.uid() and not current_role_is('admin') then
    raise exception 'unauthorized' using errcode = '42501';
  end if;

  if v_status = 'withdrawn' then
    raise exception 'cannot update withdrawn application' using errcode = '42501';
  end if;

  if p_email is null or length(trim(p_email)) = 0 then
    raise exception 'email is required' using errcode = '23514';
  end if;

  update applications
  set email = trim(p_email)::citext,
      phone = nullif(trim(p_phone), ''),
      updated_at = now()
  where id = p_application;

  return jsonb_build_object(
    'ok', true,
    'application_id', p_application,
    'email', p_email,
    'phone', p_phone
  );
end;
$$;

grant execute on function update_my_contact_info(uuid, citext, text) to authenticated;

commit;

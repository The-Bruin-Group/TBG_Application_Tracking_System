-- 027 — Security hardening, Foreign Key index additions, and query performance optimizations
--
-- 1. Security & RPC Authorization:
--    - Enforce admin-only caller authorization and revoke public execution on `copy_round_config`.
--    - Restrict `get_google_form_sync_config` to `current_role_is('admin')`.
-- 2. Bug Fixes:
--    - Correct SQL syntax in `reset_candidate_stage_status` audit logging INSERT statement.
-- 3. Missing Foreign Key B-Tree Indexes:
--    - Add indexes on foreign keys to eliminate sequential table scans during cascading deletes, joins, and filters.
-- 4. View Performance:
--    - Refactor `review_scores` view to eliminate correlated subqueries via pre-aggregated CTEs and single lateral json unpack.

begin;

-- ---------------------------------------------------------------------------
-- 1. Security & RPC Authorization Gating
-- ---------------------------------------------------------------------------

create or replace function copy_round_config(p_from uuid, p_to uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') then
    raise exception 'only an admin may copy round configuration' using errcode = '42501';
  end if;

  insert into round_categories (cycle_id, stage, key, label, position)
  select p_to, stage, key, label, position from round_categories where cycle_id = p_from
  on conflict do nothing;

  insert into rubric_bands (cycle_id, stage, category_key, score, title, detail)
  select p_to, stage, category_key, score, title, detail from rubric_bands where cycle_id = p_from
  on conflict do nothing;
end;
$$;

revoke all on function copy_round_config(uuid, uuid) from public, anon;
grant execute on function copy_round_config(uuid, uuid) to authenticated;

comment on function copy_round_config(uuid, uuid) is
  'Copies round categories and rubric bands from one cycle to another. Restricted to administrators.';

create or replace function get_google_form_sync_config(p_cycle uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cycle_id uuid;
  v_cycle record;
begin
  if not current_role_is('admin') then
    raise exception 'only administrators may view sync configuration' using errcode = '42501';
  end if;

  if p_cycle is not null then
    select * into v_cycle from cycles where id = p_cycle;
  else
    select * into v_cycle from cycles where is_active limit 1;
  end if;

  if v_cycle.id is null then
    raise exception 'No active recruitment cycle found' using errcode = 'P0002';
  end if;

  return jsonb_build_object(
    'cycle_id', v_cycle.id,
    'cycle_name', v_cycle.name,
    'webhook_secret', v_cycle.webhook_secret,
    'sync_enabled', v_cycle.sync_enabled,
    'field_mappings', v_cycle.field_mappings
  );
end;
$$;

revoke all on function get_google_form_sync_config(uuid) from public, anon;
grant execute on function get_google_form_sync_config(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Bug Fix in reset_candidate_stage_status
-- ---------------------------------------------------------------------------

create or replace function reset_candidate_stage_status(
  p_app_id uuid,
  p_cohort text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rec record;
  v_cohort_stage stage;
  v_target_stage stage;
  v_target_status application_status;
  v_actor_id uuid;
begin
  if not current_role_is('admin') then
    raise exception 'only administrators may reset candidate status' using errcode = '42501';
  end if;

  v_actor_id := auth.uid();

  select * into v_rec
  from applications
  where id = p_app_id
  for update;

  if not found then
    raise exception 'Application % not found', p_app_id using errcode = 'P0002';
  end if;

  case p_cohort
    when 'application' then v_cohort_stage := 'application'::stage;
    when 'coffee_chat' then v_cohort_stage := 'coffee_chat'::stage;
    when 'group_showcase' then v_cohort_stage := 'group_showcase'::stage;
    when 'final_round' then v_cohort_stage := 'group_showcase'::stage;
    when 'decision' then v_cohort_stage := 'decision'::stage;
    else
      raise exception 'Unknown cohort: %', p_cohort using errcode = '22023';
  end case;

  if p_cohort in ('group_showcase', 'final_round') then
    if v_rec.stage = 'final_round' then
      v_target_stage := 'final_round'::stage;
    else
      v_target_stage := 'group_showcase'::stage;
    end if;
  else
    v_target_stage := v_cohort_stage;
  end if;

  v_target_status := 'in_progress'::application_status;

  update applications
  set
    stage = v_target_stage,
    status = v_target_status
  where id = p_app_id;

  insert into application_events (
    application_id,
    actor_id,
    from_stage,
    to_stage,
    from_status,
    to_status,
    note
  ) values (
    p_app_id,
    v_actor_id,
    v_rec.stage,
    v_cohort_stage,
    v_rec.status,
    'in_progress',
    'Deliberation RPC: reset to ' || v_cohort_stage::text || ' in_progress'
  );

  return jsonb_build_object(
    'application_id', p_app_id,
    'stage', v_target_stage,
    'status', v_target_status
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Missing Foreign Key B-Tree Indexes
-- ---------------------------------------------------------------------------

create index if not exists idx_pnm_group_hosts_member on pnm_group_hosts(member_id);
create index if not exists idx_round_attendance_checked_in_by on round_attendance(checked_in_by);
create index if not exists idx_coffee_chat_preferences_member on coffee_chat_preferences(member_id);
create index if not exists idx_interview_slot_interviewers_user on interview_slot_interviewers(user_id);
create index if not exists idx_application_events_actor on application_events(actor_id);
create index if not exists idx_staff_allowlist_invited_by on staff_allowlist(invited_by);
create index if not exists idx_pairwise_comparisons_winner on pairwise_comparisons(winner_application_id);
create index if not exists idx_application_responses_question on application_responses(question_id);

-- ---------------------------------------------------------------------------
-- 4. View Performance Optimization for review_scores
-- ---------------------------------------------------------------------------

create or replace view review_scores with (security_barrier = true) as
with cat_counts as (
  select
    cycle_id,
    stage,
    count(*) as category_count,
    array_agg(key) as category_keys
  from round_categories
  group by cycle_id, stage
)
select
  r.id                as review_id,
  r.application_id,
  r.reviewer_id,
  r.stage,
  r.submitted_at,
  a.cycle_id,
  s.overall_score,
  s.scored_count,
  coalesce(cc.category_count, 0) as category_count,
  (
    coalesce(cc.category_count, 0) > 0
    and not exists (
      select 1
      from unnest(cc.category_keys) k
      where jsonb_typeof(r.scores -> k) is distinct from 'number'
    )
  ) as is_complete
from reviews r
join applications a on a.id = r.application_id
left join cat_counts cc on cc.cycle_id = a.cycle_id and cc.stage = r.stage
left join lateral (
  select
    avg((e.value)::numeric) as overall_score,
    count(*) as scored_count
  from jsonb_each(r.scores) e
  where jsonb_typeof(e.value) = 'number'
) s on true
where is_staff();

comment on view review_scores is
  'Per-review score metrics. Filtered to staff only to prevent applicant score snooping.';

grant select on review_scores to authenticated;

commit;

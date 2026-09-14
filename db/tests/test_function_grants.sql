-- ===========================================================================
-- The Bruin Group ATS — function EXECUTE grants (stage 3b)
-- File: db/tests/test_function_grants.sql
-- (stage 3b grants, stage 3c caller checks)
--
-- Only the Worker's service key calls the database's functions (migration
-- 20260914130000). These pin that down from the catalog, so a migration that
-- adds or re-grants a function the wrong way fails here rather than in prod.
-- Needs 01_grants.sql applied BEFORE the schema, as CI does.
--
--   F1. anon and authenticated can execute exactly the RLS helpers, nothing else.
--   F2. The service role can execute every function the Worker calls.
--   F3. The service role cannot execute the internal cores it was revoked from.
--   F4. A function created now is not executable by PUBLIC, anon or
--       authenticated, and is by the service role (default privileges).
--   F5. custom_access_token_hook is Supabase Auth's alone.
--   F6. A signed-in caller of a staff function is refused by the grant (42501)
--       before its body runs.
--   F7. With the grant as the boundary, functions stop reading who the caller
--       is (stage 3c): only the RLS helpers and the protect_* triggers still
--       call current_role_is / is_staff / auth.uid() / auth.jwt(). Stage 3d
--       shortens that list to the helpers; stage 4 drops them.
-- ===========================================================================

begin;

do $$
declare
  v_tests  int := 0;
  v_passed int := 0;
  v_got    text;
  v_state  text;
  v_msg    text;
  -- Every function server/src/data/ calls, by .rpc(), staffRpc() or a raw
  -- PostgREST /rpc/ fetch. Add to this list when the Worker calls a new one.
  v_worker text[] := array[
    'activate_cycle', 'application_rankings', 'application_scores_adjusted',
    'batch_advance_candidates_for_actor', 'batch_set_candidate_status_for_actor',
    'claim_pnm_group_for_actor', 'close_cycle', 'create_cycle', 'delete_applicant_account',
    'delete_cycle', 'deliberation_scores_adjusted', 'generate_pnm_groups',
    'get_candidate_deliberation_detail', 'get_cycle_webhook_secret',
    'get_stage_deliberation_data', 'move_pnm_group_member_for_actor',
    'pairwise_admin_snapshot', 'pairwise_reviewer_progress', 'prune_pairwise_comparisons',
    'reassign_pairwise_reviewer', 'rebalance_pairwise_comparisons',
    'reset_candidate_stage_status_for_actor', 'reset_pnm_groups', 'reviewer_progress',
    'rotate_cycle_webhook_secret', 'round_review_notes', 'save_cycle_questions',
    'update_cycle_field_config'
  ];
begin
  -- F1
  v_tests := v_tests + 1;
  select string_agg(distinct p.proname, ', ' order by p.proname) into v_got
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prokind = 'f'
    and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
    and (has_function_privilege('anon', p.oid, 'execute')
         or has_function_privilege('authenticated', p.oid, 'execute'));
  if v_got = 'current_role_is, is_staff, reviewer_may_see_names' then
    v_passed := v_passed + 1;
    raise notice '  [PASS] F1: anon/authenticated can execute only the RLS helpers (%)', v_got;
  else
    raise exception '  [FAIL] F1: anon/authenticated can execute: %', v_got;
  end if;

  -- F2
  v_tests := v_tests + 1;
  select string_agg(w, ', ') into v_got
  from unnest(v_worker) w
  where not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = w
      and has_function_privilege('service_role', p.oid, 'execute'));
  if v_got is null then
    v_passed := v_passed + 1;
    raise notice '  [PASS] F2: the service role can execute all % Worker functions', cardinality(v_worker);
  else
    raise exception '  [FAIL] F2: the service role cannot execute: %', v_got;
  end if;

  -- F3
  v_tests := v_tests + 1;
  select string_agg(p.proname, ', ' order by p.proname) into v_got
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prokind = 'f'
    and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
    and not has_function_privilege('service_role', p.oid, 'execute');
  if v_got = 'apply_candidate_transition, claim_pnm_group_core, move_pnm_group_member_core' then
    v_passed := v_passed + 1;
    raise notice '  [PASS] F3: the internal cores stay closed to the service role (%)', v_got;
  else
    raise exception '  [FAIL] F3: the service role is refused exactly: %', coalesce(v_got, '(nothing)');
  end if;

  -- F4
  v_tests := v_tests + 1;
  create function public._test_new_function() returns int language sql as 'select 1';
  if not has_function_privilege('anon', 'public._test_new_function()', 'execute')
     and not has_function_privilege('authenticated', 'public._test_new_function()', 'execute')
     and has_function_privilege('service_role', 'public._test_new_function()', 'execute')
     and not exists (
       select 1 from pg_proc p, aclexplode(p.proacl) a
       where p.oid = 'public._test_new_function()'::regprocedure and a.grantee = 0) then
    v_passed := v_passed + 1;
    raise notice '  [PASS] F4: a new function is the service role''s only';
  else
    raise exception '  [FAIL] F4: a new function is open: %',
      (select proacl::text from pg_proc where oid = 'public._test_new_function()'::regprocedure);
  end if;
  drop function public._test_new_function();

  -- F5
  v_tests := v_tests + 1;
  if has_function_privilege('supabase_auth_admin', 'public.custom_access_token_hook(jsonb)', 'execute')
     and not has_function_privilege('authenticated', 'public.custom_access_token_hook(jsonb)', 'execute')
     and not has_function_privilege('anon', 'public.custom_access_token_hook(jsonb)', 'execute') then
    v_passed := v_passed + 1;
    raise notice '  [PASS] F5: custom_access_token_hook is executable by Supabase Auth only';
  else
    raise exception '  [FAIL] F5: custom_access_token_hook grants are %',
      (select proacl::text from pg_proc where proname = 'custom_access_token_hook');
  end if;

  -- F6: as a signed-in admin, the way PostgREST would run a browser's RPC.
  v_tests := v_tests + 1; v_state := null;
  perform set_config('request.jwt.claims', '{"role": "authenticated"}', true);
  perform set_config('role', 'authenticated', true);
  begin
    perform get_cycle_webhook_secret(gen_random_uuid());
  exception when others then v_state := sqlstate; v_msg := sqlerrm;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  if v_state = '42501' and v_msg like 'permission denied for function%' then
    v_passed := v_passed + 1;
    raise notice '  [PASS] F6: a signed-in caller of a staff function is refused by the grant (42501)';
  else
    raise exception '  [FAIL] F6: % %', coalesce(v_state, 'none — the call ran'), coalesce(v_msg, '');
  end if;

  -- F7
  v_tests := v_tests + 1;
  select string_agg(p.proname, ', ' order by p.proname) into v_got
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prokind = 'f'
    and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
    and p.prosrc ~ '(current_role_is\(|is_staff\(\)|auth\.uid\(\)|auth\.jwt\(\))';
  if v_got = 'current_role_is, is_staff, protect_application_insert, protect_application_stage_status, '
          || 'protect_deliberation_vote_phase, protect_pairwise_immutable_fields, protect_review_phase, '
          || 'protect_users_insert, protect_users_role' then
    v_passed := v_passed + 1;
    raise notice '  [PASS] F7: only the RLS helpers and the protect_* triggers read the caller';
  else
    raise exception '  [FAIL] F7: functions reading the caller: %', v_got;
  end if;

  raise notice '=======================================================';
  raise notice 'Function grants suite complete: % / % tests PASSED', v_passed, v_tests;
  raise notice '=======================================================';
  if v_passed <> v_tests then
    raise exception 'Function grants suite failed: % tests failed', v_tests - v_passed;
  end if;
end;
$$;

rollback;

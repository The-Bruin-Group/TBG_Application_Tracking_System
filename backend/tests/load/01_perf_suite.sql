-- ===========================================================================
-- Scalability timing + structural suite.
--
-- Runs after 00_perf_seed.sql against the seeded 'Perf Load Cycle'. For each hot
-- read path it captures EXPLAIN (ANALYZE) execution time and the set of tables
-- scanned sequentially, then:
--   * RPCs / cohort aggregations  -> timed against a generous ceiling only
--     (catches catastrophic blowups; plpgsql internals are opaque to EXPLAIN).
--   * Point-lookup access paths   -> asserted to use an index, i.e. NO Seq Scan
--     on the large table (run as postgres so RLS noise doesn't mask the plan).
--
-- Ceilings are deliberately loose and tier-independent: this guards against
-- order-of-magnitude regressions, not millisecond drift on a shared runner.
-- Emits a timing report and fails if any row is FAIL.
-- ===========================================================================

-- Collect the relation names scanned sequentially anywhere in a plan tree.
create or replace function _perf_seqscan_rels(p_plan jsonb) returns text[]
language sql immutable as $$
  with recursive nodes(node) as (
    select p_plan
    union all
    select child
    from nodes, lateral jsonb_array_elements(coalesce(node -> 'Plans', '[]'::jsonb)) child
  )
  select coalesce(array_agg(node ->> 'Relation Name'), '{}')
  from nodes
  where node ->> 'Node Type' = 'Seq Scan'
    and node ? 'Relation Name';
$$;

create temp table _perf_results (
  seq        serial,
  label      text,
  exec_ms    numeric,
  ceiling_ms numeric,
  seq_scans  text[],
  verdict    text,
  detail     text
);

-- Measure one statement. p_forbid_seqscan: tables that MUST be index-accessed.
create or replace function _perf_measure(
  p_label          text,
  p_sql            text,
  p_forbid_seqscan text[] default '{}',
  p_ceiling_ms     numeric default 30000
) returns void
language plpgsql as $$
declare
  v_plan    jsonb;
  v_exec    numeric;
  v_seq     text[];
  v_bad     text[];
  v_verdict text := 'PASS';
  v_detail  text := '';
begin
  execute 'explain (analyze, buffers, format json) ' || p_sql into v_plan;
  v_exec := (v_plan -> 0 ->> 'Execution Time')::numeric;
  v_seq  := _perf_seqscan_rels(v_plan -> 0 -> 'Plan');

  select array_agg(t) into v_bad from unnest(p_forbid_seqscan) t where t = any(v_seq);
  if v_bad is not null then
    v_verdict := 'FAIL';
    v_detail  := 'sequential scan on ' || array_to_string(v_bad, ', ') || ' (expected index)';
  elsif v_exec > p_ceiling_ms then
    v_verdict := 'FAIL';
    v_detail  := format('%.0fms exceeded ceiling %sms', v_exec, p_ceiling_ms);
  end if;

  insert into _perf_results (label, exec_ms, ceiling_ms, seq_scans, verdict, detail)
  values (p_label, round(v_exec, 1), p_ceiling_ms, v_seq, v_verdict, v_detail);
end;
$$;

do $$
declare
  v_cycle    uuid;
  v_admin    uuid;
  v_reviewer uuid;
  v_app      uuid;
  v_apps     bigint;
  v_reviews  bigint;
  v_comps    bigint;
  v_report   text;
  v_total    int;
  v_fail     int;
begin
  select id into v_cycle from cycles where name = 'Perf Load Cycle' order by created_at desc limit 1;
  if v_cycle is null then
    raise exception 'no Perf Load Cycle found — run 00_perf_seed.sql first';
  end if;

  select id into v_admin    from users where email = 'admin@perf.test';
  select id into v_reviewer from users where email = 'rev1@perf.test';
  select id into v_app      from applications where cycle_id = v_cycle order by last_name limit 1;

  select count(*) into v_apps    from applications where cycle_id = v_cycle;
  select count(*) into v_reviews from reviews r join applications a on a.id = r.application_id where a.cycle_id = v_cycle;
  select count(*) into v_comps   from pairwise_comparisons where cycle_id = v_cycle;

  raise notice '=======================================================';
  raise notice 'Scalability suite — % applicants, % reviews, % comparisons', v_apps, v_reviews, v_comps;
  raise notice '=======================================================';

  -- --- Admin-context aggregations & RPCs: timed only ----------------------
  -- Set only the JWT sub, not the DB role: the RPC/view guards key off
  -- auth.uid() (current_role_is / is_staff), so the session stays postgres —
  -- which keeps access to the temp results table and, for the point-lookups
  -- below, bypasses RLS so the raw index behavior is what's measured.
  perform set_config('request.jwt.claim.sub', v_admin::text, true);

  perform _perf_measure('deliberation RPC (all candidates + scores)',
    format('select get_stage_deliberation_data(%L, %L)', v_cycle, 'application'), '{}', 10000);

  perform _perf_measure('application_rankings RPC (Bradley-Terry)',
    format('select * from application_rankings(%L, %L)', v_cycle, 'sophomore_plus'), '{}', 20000);

  perform _perf_measure('reviewer_progress RPC (scoreboard)',
    format('select * from reviewer_progress(%L)', v_cycle), '{}', 8000);

  perform _perf_measure('pairwise_reviewer_progress RPC',
    format('select * from pairwise_reviewer_progress(%L)', v_cycle), '{}', 8000);

  perform _perf_measure('get_demographics_breakdown RPC',
    format('select get_demographics_breakdown(%L)', v_cycle), '{}', 8000);

  perform _perf_measure('application_scores view (cohort aggregate)',
    format('select * from application_scores where cycle_id = %L', v_cycle), '{}', 10000);

  perform set_config('request.jwt.claim.sub', '', true);

  -- --- Point-lookup access paths: must use an index (no Seq Scan) ----------
  perform _perf_measure('member queue: reviews by reviewer_id',
    format('select * from reviews where reviewer_id = %L and stage = %L', v_reviewer, 'application'),
    array['reviews'], 3000);

  perform _perf_measure('candidate card: reviews by application_id',
    format('select * from reviews where application_id = %L and stage = %L', v_app, 'application'),
    array['reviews'], 3000);

  perform _perf_measure('member queue: assignments by reviewer_id',
    format('select * from review_assignments where reviewer_id = %L and stage = %L', v_reviewer, 'application'),
    array['review_assignments'], 3000);

  perform _perf_measure('reviewer comparisons by reviewer_id',
    format('select * from pairwise_comparisons where reviewer_id = %L', v_reviewer),
    array['pairwise_comparisons'], 3000);

  -- --- Report -------------------------------------------------------------
  select count(*) into v_total from _perf_results;
  if v_total = 0 then
    raise exception 'no perf results recorded — the measures did not run';
  end if;

  select string_agg(
           format('  %s | %s ms  (ceiling %s) | %s%s%s',
                  rpad(label, 44),
                  lpad(exec_ms::text, 9),
                  ceiling_ms::text,
                  verdict,
                  case when detail <> '' then ' — ' || detail else '' end,
                  case when array_length(seq_scans, 1) is not null
                       then '  [seq: ' || array_to_string(seq_scans, ', ') || ']' else '' end),
           E'\n' order by seq)
    into v_report
  from _perf_results;

  raise notice E'\n%\n', v_report;

  select count(*) into v_fail from _perf_results where verdict = 'FAIL';
  if v_fail > 0 then
    raise exception 'Scalability suite: % of % checks FAILED', v_fail, v_total;
  end if;
  raise notice 'Scalability suite: all % checks passed', v_total;
end;
$$;

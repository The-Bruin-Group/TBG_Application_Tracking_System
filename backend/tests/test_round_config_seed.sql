-- ===========================================================================
-- Round-config bootstrap regression test.
--
-- Guards the fix in migration 033: the FIRST cycle created on a freshly-applied
-- schema must inherit the default round categories and rubric bands. Before the
-- fix seed_round_config() returned early for the first cycle, trusting an
-- apply-time seed that matched zero rows on an empty database, so the cycle had
-- no rubric and every review in it counted as incomplete forever.
--
-- Run this against a schema-only database BEFORE any fixtures create a cycle, so
-- the "first cycle ever" branch (source is null) is the one under test. The work
-- is rolled back, leaving the database untouched.
-- ===========================================================================

begin;

do $$
declare
  v_cycle uuid;
  v_cats  integer;
  v_bands integer;
begin
  if exists (select 1 from cycles) then
    raise exception '[SKIP-GUARD] expected an empty cycles table; run this before fixtures seed a cycle';
  end if;

  insert into cycles (
    id, name, season, year,
    applications_open_at, applications_close_at,
    target_class_size, is_active
  ) values (
    gen_random_uuid(), 'Bootstrap Seed Test', 'spring', 2099,
    now(), now() + interval '1 day', 10, false
  ) returning id into v_cycle;

  select count(*) into v_cats  from round_categories where cycle_id = v_cycle;
  select count(*) into v_bands from rubric_bands     where cycle_id = v_cycle;

  if v_cats = 0 then
    raise exception '[FAIL] first cycle auto-seeded 0 round_categories', v_cats;
  end if;
  if v_bands = 0 then
    raise exception '[FAIL] first cycle auto-seeded 0 rubric_bands';
  end if;

  raise notice '[PASS] first cycle auto-seeded % round_categories and % rubric_bands', v_cats, v_bands;
end
$$;

rollback;

-- 006 — Scoring moves into the database
--
-- Until now every score was computed in the browser: the mean of a review's
-- categories, whether a review counted as complete, reviewer calibration, and
-- the Bradley-Terry ranking that decides who advances out of the resume round.
--
-- That is the wrong place for it. Two clients on different deploys can disagree
-- about who ranks first, the numbers cannot be audited or recomputed after the
-- fact, and anything that reads the data outside the app — a SQL query, an
-- export, a future FastAPI service — has to reimplement the same arithmetic and
-- hope it matches.
--
-- Moving it requires the database to know what each round scores, which lived
-- in ROUND_CONFIG in the frontend. So that comes too, as data.
--
-- The Bradley-Terry solver is a faithful port of the TypeScript one — same
-- learning rate, regularization, iteration count, and centering — so the numbers
-- do not shift underneath anyone on the way across.

begin;

-- ---------------------------------------------------------------------------
-- What each round scores
-- ---------------------------------------------------------------------------

create table if not exists round_categories (
  cycle_id uuid not null references cycles(id) on delete cascade,
  stage    stage not null,
  key      text not null check (key ~ '^[a-z0-9_]+$'),
  label    text not null,
  position smallint not null,
  primary key (cycle_id, stage, key),
  unique (cycle_id, stage, position)
);

comment on table round_categories is
  'The 1-5 dimensions scored at each round. A review is complete when all of them have a score.';

-- What a given score is supposed to mean. `category_key` is null when the band
-- applies to the whole round; the resume round differs per category, because a
-- resume and a written answer are not judged the same way.
create table if not exists rubric_bands (
  cycle_id     uuid not null references cycles(id) on delete cascade,
  stage        stage not null,
  category_key text,
  score        smallint not null check (score between 1 and 5),
  title        text not null,
  detail       text not null,
  unique (cycle_id, stage, category_key, score)
);

alter table round_categories enable row level security;
alter table rubric_bands enable row level security;

drop policy if exists round_categories_read on round_categories;
create policy round_categories_read on round_categories for select using (auth.uid() is not null);
drop policy if exists round_categories_admin on round_categories;
create policy round_categories_admin on round_categories for all
  using (current_role_is('admin')) with check (current_role_is('admin'));

drop policy if exists rubric_bands_read on rubric_bands;
create policy rubric_bands_read on rubric_bands for select using (auth.uid() is not null);
drop policy if exists rubric_bands_admin on rubric_bands;
create policy rubric_bands_admin on rubric_bands for all
  using (current_role_is('admin')) with check (current_role_is('admin'));

-- ---------------------------------------------------------------------------
-- Seed the defaults for every existing cycle
-- ---------------------------------------------------------------------------

insert into round_categories (cycle_id, stage, key, label, position)
select c.id, v.stage::stage, v.key, v.label, v.position
from cycles c
cross join (values
  ('application',    'resume',             'Resume',                  0),
  ('application',    'why_tbg',            'Why The Bruin Group?',    1),
  ('application',    'why_consulting',     'Why Consulting?',         2),
  ('coffee_chat',    'cc_motivation',      'Motivation & fit',        0),
  ('coffee_chat',    'cc_communication',   'Communication',           1),
  ('coffee_chat',    'cc_curiosity',       'Curiosity & questions',   2),
  ('group_showcase', 'gi_collaboration',   'Collaboration',           0),
  ('group_showcase', 'gi_problem_solving', 'Problem-solving',         1),
  ('group_showcase', 'gi_communication',   'Communication',           2),
  ('group_showcase', 'gi_leadership',      'Leadership',              3),
  ('final_round',    'fi_structure',       'Structure',               0),
  ('final_round',    'fi_analysis',        'Analysis',                1),
  ('final_round',    'fi_business',        'Business sense',          2),
  ('final_round',    'fi_communication',   'Communication',           3),
  ('decision',       'fi_structure',       'Structure',               0),
  ('decision',       'fi_analysis',        'Analysis',                1),
  ('decision',       'fi_business',        'Business sense',          2),
  ('decision',       'fi_communication',   'Communication',           3)
) as v(stage, key, label, position)
on conflict do nothing;

insert into rubric_bands (cycle_id, stage, category_key, score, title, detail)
select c.id, v.stage::stage, v.category_key, v.score, v.title, v.detail
from cycles c
cross join (values
  -- Resume screen, resume itself
  ('application','resume',5,'Exceptional','Multiple roles they clearly owned, each with a number attached. Would be a strong candidate anywhere.'),
  ('application','resume',4,'Strong','Real responsibility somewhere — a lead role, an internship with output, or something they built and shipped.'),
  ('application','resume',3,'Solid','Involved and consistent, but the impact is described rather than measured.'),
  ('application','resume',2,'Thin','Membership without responsibility. Titles with no work behind them.'),
  ('application','resume',1,'No signal','Little to evaluate, or nothing beyond coursework.'),
  -- Resume screen, written answers
  ('application',null,5,'Exceptional','Specific, self-aware, and reasoned. Tells you something the resume could not.'),
  ('application',null,4,'Strong','Concrete example with a clear why. Answers the prompt that was asked.'),
  ('application',null,3,'Solid','Reasonable and on-topic, but could have been written by half the pool.'),
  ('application',null,2,'Generic','Restates the prompt. No evidence, no specificity.'),
  ('application',null,1,'No effort','One line, off-topic, or clearly unedited.'),
  -- Live rounds
  ('coffee_chat',null,5,'Exceptional','Among the best you have seen this cycle. No reservations.'),
  ('coffee_chat',null,4,'Strong','Clearly above bar. A minor gap at most.'),
  ('coffee_chat',null,3,'On the fence','Fine, but nothing that separates them from the pool.'),
  ('coffee_chat',null,2,'Below bar','A real concern you can name specifically.'),
  ('coffee_chat',null,1,'No','Would not move forward under any read.'),
  ('group_showcase',null,5,'Exceptional','Among the best you have seen this cycle. No reservations.'),
  ('group_showcase',null,4,'Strong','Clearly above bar. A minor gap at most.'),
  ('group_showcase',null,3,'On the fence','Fine, but nothing that separates them from the pool.'),
  ('group_showcase',null,2,'Below bar','A real concern you can name specifically.'),
  ('group_showcase',null,1,'No','Would not move forward under any read.'),
  ('final_round',null,5,'Exceptional','Among the best you have seen this cycle. No reservations.'),
  ('final_round',null,4,'Strong','Clearly above bar. A minor gap at most.'),
  ('final_round',null,3,'On the fence','Fine, but nothing that separates them from the pool.'),
  ('final_round',null,2,'Below bar','A real concern you can name specifically.'),
  ('final_round',null,1,'No','Would not move forward under any read.')
) as v(stage, category_key, score, title, detail)
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- One review's score
-- ---------------------------------------------------------------------------

-- `overall_score` averages every numeric entry in the review, matching what the
-- frontend did. `is_complete` is stricter: every category the round defines must
-- carry a number, so a review with three of four filled in is still in progress.
create or replace view review_scores with (security_barrier = true) as
select
  r.id                as review_id,
  r.application_id,
  r.reviewer_id,
  r.stage,
  r.submitted_at,
  a.cycle_id,
  (
    select avg((e.value)::numeric)
    from jsonb_each(r.scores) e
    where jsonb_typeof(e.value) = 'number'
  ) as overall_score,
  (
    select count(*)
    from jsonb_each(r.scores) e
    where jsonb_typeof(e.value) = 'number'
  ) as scored_count,
  (select count(*) from round_categories rc
    where rc.cycle_id = a.cycle_id and rc.stage = r.stage) as category_count,
  (
    (select count(*) from round_categories rc
      where rc.cycle_id = a.cycle_id and rc.stage = r.stage) > 0
    and not exists (
      select 1 from round_categories rc
      where rc.cycle_id = a.cycle_id and rc.stage = r.stage
        and jsonb_typeof(r.scores -> rc.key) is distinct from 'number'
    )
  ) as is_complete
from reviews r
join applications a on a.id = r.application_id;

grant select on review_scores to authenticated;

-- Per application and round: the consensus number the deliberation screens show.
create or replace view application_scores with (security_barrier = true) as
select
  rs.application_id,
  rs.cycle_id,
  rs.stage,
  count(*) filter (where rs.submitted_at is not null and rs.is_complete) as complete_reviews,
  count(*)                                                                as total_reviews,
  avg(rs.overall_score) filter (where rs.submitted_at is not null and rs.is_complete) as mean_score,
  min(rs.overall_score) filter (where rs.submitted_at is not null and rs.is_complete) as low_score,
  max(rs.overall_score) filter (where rs.submitted_at is not null and rs.is_complete) as high_score
from review_scores rs
group by rs.application_id, rs.cycle_id, rs.stage;

grant select on application_scores to authenticated;

-- ---------------------------------------------------------------------------
-- Calibrated ranking (Bradley-Terry)
-- ---------------------------------------------------------------------------

-- A faithful port of the TypeScript solver: gradient ascent on the log
-- likelihood with L2 regularization, then centered and squashed so scores land
-- in (0, 1) and are comparable within a pool.
--
-- Comparison indices are resolved once up front rather than per iteration —
-- 200 iterations over a few hundred comparisons is fine, 200 iterations of
-- array_position over the applicant list is not.
create or replace function application_rankings(
  p_cycle uuid,
  p_pool  applicant_pool default null
)
returns table (
  application_id   uuid,
  pool             applicant_pool,
  rank             integer,
  score            numeric,
  wins             integer,
  losses           integer,
  comparison_count integer,
  uncertainty      numeric
)
language plpgsql stable security definer set search_path = public as $$
declare
  pools      applicant_pool[];
  pool_name  applicant_pool;
  v_ids      uuid[];
  v_theta    double precision[];
  v_grad     double precision[];
  v_win_idx  integer[];
  v_lose_idx integer[];
  n          integer;
  m          integer;
  it         integer;
  k          integer;
  i          integer;
  lr         constant double precision := 0.08;
  reg        constant double precision := 0.2;
  iters      constant integer := 200;
  prob       double precision;
  resid      double precision;
  mean_theta double precision;
begin
  if not is_staff() then
    raise exception 'only club staff may read rankings' using errcode = '42501';
  end if;

  -- Results are returned per pool rather than collected in a temp table: a
  -- STABLE function may not write, and rank partitions by pool anyway, so each
  -- pool can be emitted as soon as it is solved.
  pools := case when p_pool is null
                then array['freshman', 'sophomore_plus']::applicant_pool[]
                else array[p_pool] end;

  foreach pool_name in array pools loop
    select array_agg(a.id order by a.id) into v_ids
    from applications a
    where a.cycle_id = p_cycle
      and a.stage = 'application'
      and a.status <> 'withdrawn'
      and a.pool = pool_name;

    n := coalesce(array_length(v_ids, 1), 0);
    continue when n = 0;

    -- Resolve each submitted comparison to a pair of array positions once.
    select
      array_agg(array_position(v_ids, c.winner_application_id)),
      array_agg(array_position(
        v_ids,
        case when c.winner_application_id = c.application_a_id
             then c.application_b_id else c.application_a_id end))
      into v_win_idx, v_lose_idx
    from pairwise_comparisons c
    where c.cycle_id = p_cycle
      and c.pool = pool_name
      and c.submitted_at is not null
      and c.winner_application_id is not null
      and c.application_a_id = any(v_ids)
      and c.application_b_id = any(v_ids);

    m := coalesce(array_length(v_win_idx, 1), 0);

    v_theta := array_fill(0::double precision, array[n]);

    for it in 1..iters loop
      v_grad := array_fill(0::double precision, array[n]);

      for k in 1..m loop
        prob  := 1.0 / (1.0 + exp(v_theta[v_lose_idx[k]] - v_theta[v_win_idx[k]]));
        resid := 1.0 - prob;
        v_grad[v_win_idx[k]]  := v_grad[v_win_idx[k]]  + resid;
        v_grad[v_lose_idx[k]] := v_grad[v_lose_idx[k]] - resid;
      end loop;

      for i in 1..n loop
        v_theta[i] := v_theta[i] + lr * (v_grad[i] - reg * v_theta[i]);
      end loop;
    end loop;

    select avg(t) into mean_theta from unnest(v_theta) t;

    return query
    select
      x.app_id,
      pool_name,
      (row_number() over (
         order by x.sc desc, x.cmp desc, x.app_id
       ))::integer,
      x.sc,
      x.w,
      x.l,
      x.cmp,
      x.unc
    from (
      -- `gs(idx)` rather than `i`: a bare `i` collides with the PL/pgSQL loop
      -- variable of the same name and Postgres refuses the ambiguity.
      select
        v_ids[gs.idx] as app_id,
        (1.0 / (1.0 + exp(-(v_theta[gs.idx] - mean_theta))))::numeric as sc,
        cnt.wins as w,
        cnt.losses as l,
        (cnt.wins + cnt.losses) as cmp,
        (1.0 / sqrt(cnt.wins + cnt.losses + 1))::numeric as unc
      from generate_series(1, n) as gs(idx)
      cross join lateral (
        select
          count(*) filter (where c.winner_application_id = v_ids[gs.idx])::integer as wins,
          count(*) filter (where c.winner_application_id <> v_ids[gs.idx])::integer as losses
        from pairwise_comparisons c
        where c.cycle_id = p_cycle
          and c.pool = pool_name
          and c.submitted_at is not null
          and c.winner_application_id is not null
          and v_ids[gs.idx] in (c.application_a_id, c.application_b_id)
      ) cnt
    ) x;
  end loop;
end;
$$;

revoke all on function application_rankings(uuid, applicant_pool) from public, anon;
grant execute on function application_rankings(uuid, applicant_pool) to authenticated;

-- ---------------------------------------------------------------------------
-- Reviewer calibration
-- ---------------------------------------------------------------------------

-- Assigned work versus finished work, plus the mean score each reviewer gives —
-- which is what makes a harsh or lenient grader visible on the scoreboard.
create or replace function reviewer_progress(p_cycle uuid)
returns table (
  reviewer_id      uuid,
  full_name        text,
  email            text,
  role             role,
  assigned         integer,
  complete         integer,
  in_progress      integer,
  not_started      integer,
  mean_score       numeric,
  last_activity_at timestamptz
)
language sql stable security definer set search_path = public as $$
  with assignments as (
    select ra.reviewer_id, ra.application_id, a.stage
    from review_assignments ra
    join applications a on a.id = ra.application_id
    where a.cycle_id = p_cycle and ra.stage = a.stage
  ),
  joined as (
    select
      asg.reviewer_id,
      asg.application_id,
      rs.submitted_at,
      rs.is_complete,
      rs.overall_score
    from assignments asg
    left join review_scores rs
      on rs.application_id = asg.application_id
     and rs.reviewer_id = asg.reviewer_id
     and rs.stage = asg.stage
  )
  select
    u.id,
    u.full_name,
    u.email::text,
    u.role,
    count(j.application_id)::integer,
    count(*) filter (where j.submitted_at is not null and j.is_complete)::integer,
    count(*) filter (where j.submitted_at is null and j.overall_score is not null
                        or (j.submitted_at is not null and not j.is_complete))::integer,
    count(*) filter (where j.submitted_at is null and j.overall_score is null)::integer,
    avg(j.overall_score) filter (where j.submitted_at is not null and j.is_complete),
    max(j.submitted_at)
  from joined j
  join users u on u.id = j.reviewer_id
  where is_staff()
  group by u.id, u.full_name, u.email, u.role
  order by u.full_name;
$$;

revoke all on function reviewer_progress(uuid) from public, anon;
grant execute on function reviewer_progress(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Funnel
-- ---------------------------------------------------------------------------

create or replace function funnel_counts(p_cycle uuid)
returns table (stage stage, reached integer, active integer, rejected integer)
language sql stable security definer set search_path = public as $$
  select
    s.stage,
    count(a.id) filter (where array_position(enum_range(null::stage), a.stage)
                            >= array_position(enum_range(null::stage), s.stage))::integer,
    count(a.id) filter (where a.stage = s.stage
                          and a.status not in ('rejected', 'withdrawn'))::integer,
    count(a.id) filter (where a.stage = s.stage and a.status = 'rejected')::integer
  from unnest(enum_range(null::stage)) as s(stage)
  left join applications a on a.cycle_id = p_cycle and a.status <> 'withdrawn'
  where is_staff()
  group by s.stage
  order by array_position(enum_range(null::stage), s.stage);
$$;

revoke all on function funnel_counts(uuid) from public, anon;
grant execute on function funnel_counts(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- New cycles inherit the rubric
-- ---------------------------------------------------------------------------

create or replace function copy_round_config(p_from uuid, p_to uuid) returns void
language sql security definer set search_path = public as $$
  insert into round_categories (cycle_id, stage, key, label, position)
  select p_to, stage, key, label, position from round_categories where cycle_id = p_from
  on conflict do nothing;

  insert into rubric_bands (cycle_id, stage, category_key, score, title, detail)
  select p_to, stage, category_key, score, title, detail from rubric_bands where cycle_id = p_from
  on conflict do nothing;
$$;

commit;

-- ---------------------------------------------------------------------------
-- A new cycle inherits the rubric automatically
-- ---------------------------------------------------------------------------

-- A trigger rather than a call inside create_cycle(): a cycle inserted any other
-- way — the SQL editor, a future import, a fixture — would otherwise have no
-- categories, and every review in it would count as incomplete forever.
begin;

create or replace function seed_round_config() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  source uuid;
begin
  select c.id into source
  from cycles c
  where c.id <> new.id
    and exists (select 1 from round_categories rc where rc.cycle_id = c.id)
  order by c.year desc, c.created_at desc
  limit 1;

  if source is null then
    return new;  -- first cycle ever; migration 006 seeds the defaults
  end if;

  perform copy_round_config(source, new.id);
  return new;
end;
$$;

drop trigger if exists cycles_seed_round_config on cycles;
create trigger cycles_seed_round_config
  after insert on cycles
  for each row execute function seed_round_config();

commit;

-- ---------------------------------------------------------------------------
-- Fix: NULL category_key defeated the unique constraint
-- ---------------------------------------------------------------------------

-- `unique (cycle_id, stage, category_key, score)` does not constrain rows whose
-- category_key is NULL, because NULL is never equal to NULL. Every round-wide
-- band therefore re-inserted on each run despite `on conflict do nothing`, and
-- the grading screen would have shown the same rubric line five times over.
--
-- An expression index over coalesce(category_key, '') gives NULL a value to
-- collide on.
begin;

delete from rubric_bands b
using rubric_bands keep
where b.ctid > keep.ctid
  and b.cycle_id = keep.cycle_id
  and b.stage    = keep.stage
  and b.score    = keep.score
  and b.category_key is not distinct from keep.category_key;

alter table rubric_bands
  drop constraint if exists rubric_bands_cycle_id_stage_category_key_score_key;

create unique index if not exists rubric_bands_unique_idx
  on rubric_bands (cycle_id, stage, coalesce(category_key, ''), score);

commit;

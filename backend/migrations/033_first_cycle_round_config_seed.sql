-- 033 — First-cycle round-config bootstrap
--
-- Fixes a latent bootstrap bug: the default round categories and rubric bands
-- were seeded by a top-level `insert ... select from cycles` that ran once, at
-- schema-apply time. On a database provisioned from schema.sql (empty `cycles`
-- at apply time) that insert matched zero rows, and seed_round_config() then
-- returned early for the first cycle created afterwards — so that cycle inherited
-- no rubric at all and every review in it counted as incomplete forever.
--
-- This factors the canonical defaults into seed_default_round_config(cycle) and
-- has seed_round_config() call it for the first cycle instead of copying from a
-- sibling that does not exist yet. Existing cycles missing config are backfilled.
--
-- Idempotent: safe to re-run.

begin;

create or replace function seed_default_round_config(p_cycle uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into round_categories (cycle_id, stage, key, label, position)
  select p_cycle, v.stage::stage, v.key, v.label, v.position
  from (values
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
  select p_cycle, v.stage::stage, v.category_key, v.score, v.title, v.detail
  from (values
    ('application','resume',5,'Exceptional','Multiple roles they clearly owned, each with a number attached. Would be a strong candidate anywhere.'),
    ('application','resume',4,'Strong','Real responsibility somewhere — a lead role, an internship with output, or something they built and shipped.'),
    ('application','resume',3,'Solid','Involved and consistent, but the impact is described rather than measured.'),
    ('application','resume',2,'Thin','Membership without responsibility. Titles with no work behind them.'),
    ('application','resume',1,'No signal','Little to evaluate, or nothing beyond coursework.'),
    ('application',null,5,'Exceptional','Specific, self-aware, and reasoned. Tells you something the resume could not.'),
    ('application',null,4,'Strong','Concrete example with a clear why. Answers the prompt that was asked.'),
    ('application',null,3,'Solid','Reasonable and on-topic, but could have been written by half the pool.'),
    ('application',null,2,'Generic','Restates the prompt. No evidence, no specificity.'),
    ('application',null,1,'No effort','One line, off-topic, or clearly unedited.'),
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
end;
$$;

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
    -- First cycle ever: seed the canonical defaults directly.
    perform seed_default_round_config(new.id);
    return new;
  end if;

  -- Copy the sibling cycle's config inline. This trigger is the authorization
  -- boundary (SECURITY DEFINER, and only an admin can insert a cycle), so it must
  -- not route through the admin-gated copy_round_config(), which would reject a
  -- cycle inserted by any non-JWT path (SQL editor, import, fixture).
  insert into round_categories (cycle_id, stage, key, label, position)
  select new.id, stage, key, label, position
  from round_categories where cycle_id = source
  on conflict do nothing;

  insert into rubric_bands (cycle_id, stage, category_key, score, title, detail)
  select new.id, stage, category_key, score, title, detail
  from rubric_bands where cycle_id = source
  on conflict do nothing;

  return new;
end;
$$;

-- Backfill any existing cycle that has no round categories (e.g. a first cycle
-- created before this fix on a schema-first database).
do $$
declare c record;
begin
  for c in
    select id from cycles cy
    where not exists (select 1 from round_categories rc where rc.cycle_id = cy.id)
  loop
    perform seed_default_round_config(c.id);
  end loop;
end $$;

commit;

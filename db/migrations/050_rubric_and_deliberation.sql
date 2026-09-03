-- 050 · Rubric update and member voting in deliberation
--
-- 1. Updates the 1–5 rubric bands for Coffee Chat, Group Showcase, and Final Round
--    to read: High (5), High Maybe (4), Maybe (3), Low Maybe (2), Low (1).
-- 2. Updates seed_default_round_config so newly created cycles inherit the new rubric labels.
-- 3. Updates protect_review_phase() so that club members can submit reviews/votes
--    during the 'deliberation' phase as well as the 'grading' phase.

begin;

-- Update existing rubric bands for coffee_chat, group_showcase, and final_round
update rubric_bands
set title = case score
  when 5 then 'High'
  when 4 then 'High Maybe'
  when 3 then 'Maybe'
  when 2 then 'Low Maybe'
  when 1 then 'Low'
  else title
end
where stage in ('coffee_chat', 'group_showcase', 'final_round')
  and category_key is null;

-- Update seed_default_round_config for future cycles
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
    ('coffee_chat',null,5,'High','Among the best you have seen this cycle. No reservations.'),
    ('coffee_chat',null,4,'High Maybe','Clearly above bar. A minor gap at most.'),
    ('coffee_chat',null,3,'Maybe','Fine, but nothing that separates them from the pool.'),
    ('coffee_chat',null,2,'Low Maybe','A real concern you can name specifically.'),
    ('coffee_chat',null,1,'Low','Would not move forward under any read.'),
    ('group_showcase',null,5,'High','Among the best you have seen this cycle. No reservations.'),
    ('group_showcase',null,4,'High Maybe','Clearly above bar. A minor gap at most.'),
    ('group_showcase',null,3,'Maybe','Fine, but nothing that separates them from the pool.'),
    ('group_showcase',null,2,'Low Maybe','A real concern you can name specifically.'),
    ('group_showcase',null,1,'Low','Would not move forward under any read.'),
    ('final_round',null,5,'High','Among the best you have seen this cycle. No reservations.'),
    ('final_round',null,4,'High Maybe','Clearly above bar. A minor gap at most.'),
    ('final_round',null,3,'Maybe','Fine, but nothing that separates them from the pool.'),
    ('final_round',null,2,'Low Maybe','A real concern you can name specifically.'),
    ('final_round',null,1,'Low','Would not move forward under any read.')
  ) as v(stage, category_key, score, title, detail)
  on conflict do nothing;
end;
$$;

-- Allow review edits during deliberation phase as well as grading phase
create or replace function protect_review_phase() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_phase round_phase;
begin
  if current_role_is('admin') then return coalesce(new, old); end if;

  if tg_table_name = 'pairwise_comparisons' then
    select current_phase into v_phase
    from cycles
    where id = coalesce(new.cycle_id, old.cycle_id);

    if v_phase is distinct from 'grading' then
      raise exception 'pairwise comparisons can only be edited during the grading phase' using errcode = 'P0001';
    end if;

    return coalesce(new, old);
  end if;

  select current_phase into v_phase
  from cycles c
  join applications a on a.cycle_id = c.id
  where a.id = coalesce(new.application_id, old.application_id);

  if v_phase not in ('grading', 'deliberation') then
    raise exception 'reviews can only be edited during the grading or deliberation phases' using errcode = 'P0001';
  end if;

  return coalesce(new, old);
end;
$$;

commit;

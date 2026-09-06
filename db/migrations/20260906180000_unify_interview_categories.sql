-- 20260906180000 · Unify interview categories and rubric bands
--
-- 1. Collapses categories for coffee_chat, group_showcase, final_round, and decision
--    down to a single category: ('overall', 'Overall Rating', 0).
-- 2. Updates rubric_bands for those interview stages to High (5), High Maybe (4),
--    Maybe (3), Low Maybe (2), Low (1) with empty detail text.
-- 3. Updates seed_default_round_config so newly created cycles inherit the single
--    'overall' category and simplified rubric.

begin;

-- 1. Clean up existing categories for interview rounds across all cycles
delete from round_categories
where stage in ('coffee_chat', 'group_showcase', 'final_round', 'decision');

-- Insert the unified 'overall' category for each cycle
insert into round_categories (cycle_id, stage, key, label, position)
select c.id, s.stage::stage, 'overall', 'Overall Rating', 0
from cycles c
cross join (
  values
    ('coffee_chat'),
    ('group_showcase'),
    ('final_round'),
    ('decision')
) as s(stage);

-- 2. Clean and standardize rubric bands for interview rounds across all cycles
update rubric_bands
set title = case score
      when 5 then 'High'
      when 4 then 'High Maybe'
      when 3 then 'Maybe'
      when 2 then 'Low Maybe'
      when 1 then 'Low'
      else title
    end,
    detail = ''
where stage in ('coffee_chat', 'group_showcase', 'final_round');

-- Delete legacy rubric bands for application round (the app uses pairwise comparison)
delete from rubric_bands where stage = 'application';

-- 3. Update seed_default_round_config for future cycles
create or replace function seed_default_round_config(p_cycle uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into round_categories (cycle_id, stage, key, label, position)
  select p_cycle, v.stage::stage, v.key, v.label, v.position
  from (values
    ('application',    'resume',             'Resume',                  0),
    ('application',    'why_tbg',            'Why The Bruin Group?',    1),
    ('application',    'why_consulting',     'Why Consulting?',         2),
    ('coffee_chat',    'overall',            'Overall Rating',          0),
    ('group_showcase', 'overall',            'Overall Rating',          0),
    ('final_round',    'overall',            'Overall Rating',          0),
    ('decision',       'overall',            'Overall Rating',          0)
  ) as v(stage, key, label, position)
  on conflict do nothing;

  insert into rubric_bands (cycle_id, stage, category_key, score, title, detail)
  select p_cycle, v.stage::stage, v.category_key, v.score, v.title, v.detail
  from (values
    -- Live rounds
    ('coffee_chat',null,5,'High',''),
    ('coffee_chat',null,4,'High Maybe',''),
    ('coffee_chat',null,3,'Maybe',''),
    ('coffee_chat',null,2,'Low Maybe',''),
    ('coffee_chat',null,1,'Low',''),
    ('group_showcase',null,5,'High',''),
    ('group_showcase',null,4,'High Maybe',''),
    ('group_showcase',null,3,'Maybe',''),
    ('group_showcase',null,2,'Low Maybe',''),
    ('group_showcase',null,1,'Low',''),
    ('final_round',null,5,'High',''),
    ('final_round',null,4,'High Maybe',''),
    ('final_round',null,3,'Maybe',''),
    ('final_round',null,2,'Low Maybe',''),
    ('final_round',null,1,'Low','')
  ) as v(stage, category_key, score, title, detail)
  on conflict do nothing;
end;
$$;

commit;

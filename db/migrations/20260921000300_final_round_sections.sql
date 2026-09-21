-- Final Round is graded in three sections.
--
-- The round scored one "Overall Rating". It now scores three, each 1-5: "Walk
-- Me Through Your Resume", "Behavioral", and "Case". review_scores.overall_score
-- already averages every category in a review, so the number deliberation shows
-- stays a 1-5 mean and nothing downstream changes shape.
--
-- Only cycles with no Final Round reviews are switched. review_scores marks a
-- review complete only when it scores every category the round defines now, so
-- an old {"overall": 4} review would turn incomplete and drop out of every mean.
-- Cycles that already graded Final Round keep "Overall Rating".
--
-- seed_default_round_config() now leaves a stage alone once the cycle has any
-- category for it. Before, `on conflict do nothing` filled in around what was
-- there: re-seeding a cycle still on "overall" (position 0) would have added
-- Behavioral and Case at 1 and 2 beside it, a four-way mix no review can
-- complete as intended.

begin;

create or replace function seed_default_round_config(p_cycle uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into round_categories (cycle_id, stage, key, label, position)
  select p_cycle, v.stage::stage, v.key, v.label, v.position
  from (values
    ('application',    'resume',             'Resume',                      0),
    ('application',    'why_tbg',            'Why The Bruin Group?',        1),
    ('application',    'why_consulting',     'Why Consulting?',             2),
    ('coffee_chat',    'overall',            'Overall Rating',              0),
    ('group_showcase', 'overall',            'Overall Rating',              0),
    ('final_round',    'resume_walkthrough', 'Walk Me Through Your Resume', 0),
    ('final_round',    'behavioral',         'Behavioral',                  1),
    ('final_round',    'case',               'Case',                        2),
    ('decision',       'overall',            'Overall Rating',              0)
  ) as v(stage, key, label, position)
  where not exists (
    select 1 from round_categories rc
    where rc.cycle_id = p_cycle and rc.stage = v.stage::stage
  )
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

-- Switch every cycle that has not graded Final Round yet.
delete from round_categories rc
where rc.stage = 'final_round'
  and rc.key = 'overall'
  and not exists (
    select 1 from reviews r
    join applications a on a.id = r.application_id
    where a.cycle_id = rc.cycle_id and r.stage = 'final_round'
  );

insert into round_categories (cycle_id, stage, key, label, position)
select c.id, 'final_round', v.key, v.label, v.position
from cycles c
cross join (values
  ('resume_walkthrough', 'Walk Me Through Your Resume', 0),
  ('behavioral',         'Behavioral',                  1),
  ('case',               'Case',                        2)
) as v(key, label, position)
where not exists (
  select 1 from round_categories rc
  where rc.cycle_id = c.id and rc.stage = 'final_round'
)
on conflict do nothing;

commit;

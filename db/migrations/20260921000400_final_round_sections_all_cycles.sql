-- Every cycle grades Final Round in three sections.
--
-- 20260921000300 switched only cycles with no Final Round reviews, so a cycle
-- that had graded kept "Overall Rating". Those reviews were test data, so every
-- cycle now switches. A saved {"overall": n} review stays in the table but is no
-- longer complete under review_scores; the drawer still reads it as "Overall
-- Rating" through reviewCategories().

begin;

delete from round_categories
where stage = 'final_round'
  and key = 'overall';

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

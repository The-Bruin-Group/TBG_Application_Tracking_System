-- Drop demographics.
--
-- The self-reported gender / race-ethnicity / first-gen / school answers fed
-- one admin screen, a per-round breakdown. That screen, the questions on the
-- applicant form, and the Worker's reads and writes of this table are gone, so
-- nothing collects or reads it any more. Keeping sensitive answers nobody
-- looks at is only risk, so the rows go too. No export was taken.
--
-- Nothing else depends on the table: no view, function or foreign key reads
-- it (get_demographics_breakdown was dropped in 055), and account deletion
-- relied on `on delete cascade` from applications, which needs no change. The
-- four enum types were used by this table alone.
--
-- NOTE: run this only AFTER the Worker release that stops writing here. The old
-- Worker inserts into `demographics` while an application is being submitted,
-- and would turn every submission that includes demographics into a 500.

begin;

drop table demographics;

drop type gender;
drop type race_ethnicity;
drop type first_gen;
drop type school;

commit;

-- ===========================================================================
-- Drop reviewer_progress(): per-grader progress for the rounds after the resume
-- round.
--
-- It counted each grader's work from review_assignments, which only describes
-- the resume round's pairwise queue. Coffee chat and group showcase are claimed
-- a group at a time — every claim adds assignments and switching groups never
-- removes them, so graders read as behind on groups they only looked at — and
-- the final round gives every grader every candidate with no assignments at all,
-- so it read as nothing assigned. Grader Progress is now a resume-round page, the
-- admin overview counts later rounds from the reviews themselves, and the Worker
-- no longer calls this. pairwise_reviewer_progress() stays: it is the resume
-- round's own count.
--
-- `if exists` so a database without it applies this cleanly.
-- ===========================================================================

drop function if exists reviewer_progress(uuid);

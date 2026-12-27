-- ===========================================================================
-- Drop the 1-5 deliberation scoring (#198).
--
-- Deliberation counts Yes and No votes through deliberation_vote_tally() now,
-- and the live Worker no longer calls this. The old 1-5 votes stay in
-- deliberation_votes.score. fit_candidate_scores() stays: rubric scores use it.
-- ===========================================================================

begin;

drop function deliberation_scores_adjusted(uuid, stage);

commit;

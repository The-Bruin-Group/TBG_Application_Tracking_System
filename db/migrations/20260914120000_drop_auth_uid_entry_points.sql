-- Stage 3a: drop the entry points that worked out the caller from auth.uid().
--
-- Every one of these was superseded during stages 1 and 2:
--   * batch_advance_candidates, batch_set_candidate_status,
--     reset_candidate_stage_status, claim_pnm_group_reviews and
--     move_pnm_group_member by their *_for_actor versions, which the Worker
--     calls with the service key and the actor it has already authorized;
--   * delete_my_account by delete_applicant_account;
--   * withdraw_my_application, update_my_contact_info, update_own_name and
--     update_own_avatar by the Worker's own code in server/src/data/.
--
-- They stayed only so a deploy that migrated before the new Worker went live
-- kept working. That window is closed: the stage-2 Worker is in production and
-- the browser no longer calls any database function. Nothing in the repo calls
-- them — the Worker, the client and the SQL suites all use the replacements.
--
-- Each of them read auth.uid(), which the Worker's service key never carries,
-- so this also removes ten of the functions that tie the database to the
-- browser's session — the point of stage 3.
--
-- db/schema.sql no longer defines them.

begin;

drop function if exists batch_advance_candidates(uuid[], stage);
drop function if exists batch_set_candidate_status(uuid[], application_status, text);
drop function if exists reset_candidate_stage_status(uuid, stage);
drop function if exists claim_pnm_group_reviews(uuid);
drop function if exists move_pnm_group_member(uuid, uuid);
drop function if exists delete_my_account();
drop function if exists withdraw_my_application(uuid, text);
drop function if exists update_my_contact_info(uuid, citext, text);
drop function if exists update_own_name(text, text);
drop function if exists update_own_avatar(text);

commit;

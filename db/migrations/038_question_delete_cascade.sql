-- 038 — Let removing a prompt cascade to its answers
--
-- save_cycle_questions() deletes prompts the admin removed from a cycle, and its
-- comment (and the designer UI's warning) promise this also removes those
-- prompts' answers. But application_responses.question_id was `on delete
-- restrict`, so deleting an already-answered prompt raised 23503
-- (foreign_key_violation) → PostgREST 409, rolling back the whole save.
--
-- Switch that FK to `on delete cascade` so the documented, already-warned
-- behavior actually works: removing a prompt drops its application_responses.

begin;

alter table application_responses
  drop constraint application_responses_question_id_fkey,
  add constraint application_responses_question_id_fkey
    foreign key (question_id) references questions(id) on delete cascade;

commit;

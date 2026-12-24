-- ===========================================================================
-- Drop split_full_name() (#190).
--
-- It split legacy single-field names for signup and two backfills. Signup takes
-- first and last name from the form, the backfills are done, and nothing in the
-- database or the Worker calls it.
-- ===========================================================================

begin;

drop function if exists split_full_name(text);

commit;

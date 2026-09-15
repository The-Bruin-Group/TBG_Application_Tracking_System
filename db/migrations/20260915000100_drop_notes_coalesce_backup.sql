-- ===========================================================================
-- Drop the one-off backup left by 20260915000000_coalesce_round_notes.
--
-- That migration merged each interview round's note fields into one `notes`
-- field and first copied every review it changed into
-- reviews_note_fields_pre_coalesce, so the merge could be undone. Apply this
-- only once the merged notes have been checked on the live database: after it
-- runs, the notes as they were before the merge are gone for good.
--
-- `if exists` so a database that never had the backup (or already dropped it
-- by hand) applies this cleanly. schema.sql drops its copy in the same change.
-- ===========================================================================

drop table if exists reviews_note_fields_pre_coalesce;

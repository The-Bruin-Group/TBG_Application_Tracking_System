-- ===========================================================================
-- Drop cycles.webhook_secret and the two functions that read and rotated it.
--
-- The secret authorized the Google Form sync. PR #192 retired that sync and
-- removed the Worker's webhook routes, but left these objects behind on
-- purpose: migrations apply before the new Worker deploys, so dropping them in
-- the same PR would have broken the Worker still running. That Worker is gone,
-- and nothing reads the secret any more.
--
-- The functions go first. Postgres does not track the columns a plpgsql body
-- uses, so dropping the column alone would succeed and leave them failing at
-- call time. The column takes its default with it. No cascade: anything
-- unexpected that depends on the column should stop this migration.
--
-- `if exists` so a database without them applies this cleanly.
-- ===========================================================================

drop function if exists get_cycle_webhook_secret(uuid);
drop function if exists rotate_cycle_webhook_secret(uuid);

alter table cycles drop column if exists webhook_secret;

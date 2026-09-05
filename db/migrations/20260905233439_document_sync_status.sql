-- Document sync status — the state machine behind the Cloudflare Queue import.
--
-- Google Form uploads land in the form owner's Drive, and until now that Drive
-- URL was written straight into `documents.storage_path`. That has never been a
-- path into our bucket, so `documents_bucket_read` (013/014) — which joins
-- `d.storage_path = storage.objects.name` — could never match such a row, and
-- those bytes sat outside RLS and outside round gating entirely.
--
-- The queue changes that: the webhook records the Drive file to fetch plus the
-- FINAL object path, a consumer downloads the bytes into the `documents`
-- bucket, and only then is the row 'ready'. Writing the real path up front is
-- deliberate — it means the storage read policy is correct from the moment the
-- object appears, with no second update and no window where the join is wrong.
--
-- The row is the source of truth, not the queue message. A Worker cannot write
-- a row and enqueue a message in one transaction, so `sync_status` is what the
-- reconcile sweep scans to re-enqueue anything whose enqueue was lost.
--
-- Written to be safely re-runnable: these files have historically also been
-- applied by hand in the Supabase SQL editor, not only through db/migrate.sh.

begin;

do $$ begin
  create type document_sync_status as enum ('pending', 'ready', 'failed');
exception when duplicate_object then null;
end $$;

alter table documents
  -- Existing rows all hold bytes already, so 'ready' is the correct default and
  -- keeps every one of them valid under the constraint added below.
  add column if not exists sync_status    document_sync_status not null default 'ready',
  -- The Drive file id to fetch. Null for anything uploaded directly through the
  -- applicant portal, which never had a Drive origin.
  add column if not exists source_file_id text,
  add column if not exists sync_attempts  smallint not null default 0,
  add column if not exists sync_error     text,
  add column if not exists synced_at      timestamptz;

-- byte_size is unknown until the bytes actually land.
--
-- The original `check (byte_size > 0)` is deliberately left in place: a check
-- constraint evaluates to NULL for a NULL input and NULL passes, so it goes on
-- constraining real sizes without blocking pending rows. Dropping it would mean
-- depending on Postgres's auto-generated constraint name for no benefit.
alter table documents alter column byte_size drop not null;

-- ...but a row claiming to be 'ready' must have a real size. This is what stops
-- a half-finished import from being indistinguishable from a complete one.
alter table documents drop constraint if exists documents_ready_has_size;
alter table documents
  add constraint documents_ready_has_size
  check (sync_status <> 'ready' or (byte_size is not null and byte_size > 0));

-- The reconcile sweep runs every 15 minutes and scans for stalled rows. Partial
-- on purpose: once a cycle settles nearly every row is 'ready' and outside the
-- index entirely, so the sweep stays cheap no matter how many documents exist.
create index if not exists documents_sync_pending_idx
  on documents (sync_status, uploaded_at)
  where sync_status <> 'ready';

commit;

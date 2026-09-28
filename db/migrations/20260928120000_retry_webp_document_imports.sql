-- ---------------------------------------------------------------------------
-- Re-queue the Drive imports that Storage refused for being webp
-- ---------------------------------------------------------------------------
-- 20260928000000 widened the documents bucket to accept image/webp, but a bucket's
-- MIME list is only consulted on the next upload — it does not reach back to the
-- uploads it already refused. Those are sitting at sync_status 'failed'.
--
-- How they got there: the doc-sync consumer sends Drive's own Content-Type
-- (server/src/queue/docSync.ts), which for a webp headshot is image/webp. Storage
-- answered 4xx, and the consumer treats a non-408/429 4xx as a verdict rather
-- than a hiccup — correctly, since a MIME or size rejection does not improve on
-- retry — so it recorded 'failed' and acked the message. The reconcile sweep then
-- leaves it alone on purpose: it scans 'pending' only, because re-driving a row a
-- human was meant to read would relitigate the decision every fifteen minutes.
-- Nothing else in the codebase moves a row out of 'failed', so without this they
-- stay there.
--
-- The bytes are still recoverable: source_file_id is intact and the Drive file
-- was never touched. So this is the deliberate nudge the design asks for — the
-- verdict is genuinely stale now, because the thing that caused it changed.
--
-- Scoped to webp on purpose. Every other reason a Storage upload was refused is
-- still a reason today: a .docx resume is still not an accepted MIME type, and a
-- file over the 10 MiB limit is still over it. Re-queueing those would spend an
-- attempt to arrive at the same verdict and overwrite the reason someone should
-- read. The notice below reports what was skipped so it is visible rather than
-- silently dropped.
--
-- sync_attempts goes back to 0 because each failure charged one, and the sweep
-- only re-sends rows with sync_attempts below MAX_ATTEMPTS (10, in
-- server/src/queue/reconcile.ts). A row that kept its charges could be at or over
-- budget and would be retired to 'failed' again without ever being retried.
--
-- uploaded_at is deliberately left alone: the sweep wants rows staler than 30
-- minutes, which these already are, and rewriting it would misreport when the
-- applicant actually submitted.
--
-- Data only — no schema change, so db/schema.sql needs no matching edit and the
-- drift fingerprint (which excludes row data) is unaffected. Idempotent: after
-- this runs, no row matches its own WHERE clause any more.
--
-- No explicit transaction here, so db/migrate.sh wraps this file and its
-- schema_migrations row together and the whole thing is all-or-nothing.

do $$
declare
  v_requeued integer;
  v_skipped  integer;
  v_kinds    text;
begin
  -- Recorded before the update, since the rows stop matching once it runs.
  select count(*), coalesce(string_agg(distinct kind::text, ', ' order by kind::text), 'none')
    into v_requeued, v_kinds
    from documents
   where sync_status = 'failed'
     and source_file_id is not null
     and sync_error ilike '%webp%';

  update documents
     set sync_status  = 'pending',
         sync_attempts = 0,
         sync_error   = null
   where sync_status = 'failed'
     and source_file_id is not null
     and sync_error ilike '%webp%';

  -- Drive imports still failed for some other reason. Not an error — a .docx
  -- resume or an oversized PDF belongs in this state — but worth printing, so a
  -- filter that matched nothing is distinguishable from there being nothing to
  -- match.
  select count(*) into v_skipped
    from documents
   where sync_status = 'failed'
     and source_file_id is not null;

  raise notice '[webp retry] re-queued % failed Drive import(s) (kinds: %); % still failed for other reasons',
    v_requeued, v_kinds, v_skipped;

  if v_requeued = 0 and v_skipped > 0 then
    raise notice '[webp retry] nothing matched on webp while % Drive import(s) are failed — worth reading their sync_error by hand', v_skipped;
  end if;
end
$$;

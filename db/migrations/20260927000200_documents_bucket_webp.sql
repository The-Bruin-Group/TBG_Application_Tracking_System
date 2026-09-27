-- Accept WebP headshots.
--
-- The `documents` bucket has allowed application/pdf, image/png and image/jpeg
-- since migration 013. The `avatars` bucket added image/webp when it was created
-- (20260908140000) because a browser-side image cap produces WebP -- so staff
-- avatars have accepted the format for weeks while applicant headshots have not.
-- That is drift between two buckets written at different times, not a decision.
--
-- The cost of the gap is a lost headshot, silently. The doc-sync consumer takes
-- Drive's own sniffed Content-Type over the webhook's guess (a headshot is as
-- likely to be a PNG as a JPEG), Storage refuses anything off the allowlist with
-- a 415, and the consumer correctly records that as `failed` rather than burning
-- retries on a decision. Nothing then surfaces it: `headshot_sync_status` is not
-- carried to the client the way the two resume statuses are, and `Avatar` falls
-- back to initials on a load error -- which looks exactly like an applicant who
-- never uploaded one. Two headshots in the Fall 2026 cycle are in that state.
--
-- WebP renders in every current browser, which is why this is a one-line fix and
-- HEIF is not: six more headshots failed as image/heif, and admitting those to
-- the bucket would store files that Chrome and Firefox cannot display. Storing
-- an unrenderable file is worse than refusing it, because `ready` looks correct.
-- That case needs a conversion on ingest and is deliberately not addressed here.
--
-- PDF is left on the allowlist. It is there for resumes, which share the bucket,
-- so it cannot be removed to stop the twenty applicants who have uploaded a PDF
-- as their headshot -- that needs a per-kind check, not a per-bucket one.

update storage.buckets
   set allowed_mime_types = array['application/pdf', 'image/png', 'image/jpeg', 'image/webp']
 where id = 'documents';

-- Re-open the headshots that were refused for being WebP.
--
-- `failed` is terminal: the reconcile sweep only re-enqueues rows still
-- `pending` (findStalledImports in data/documentSync.ts), so widening the
-- allowlist recovers nothing by itself. Resetting these to pending with the
-- attempt count cleared puts them back in front of the sweep, which re-sends
-- them to the queue; the bytes are still in Drive and source_file_id still
-- points at them.
--
-- Matched on the recorded error, not on content_type: a failed row keeps the
-- webhook's original guess of image/jpeg, because only recordSyncReady
-- overwrites content_type from Drive. The real type exists solely in sync_error.
update documents
   set sync_status   = 'pending',
       sync_attempts = 0,
       sync_error    = null
 where kind = 'headshot'
   and sync_status = 'failed'
   and sync_error like '%image/webp%';

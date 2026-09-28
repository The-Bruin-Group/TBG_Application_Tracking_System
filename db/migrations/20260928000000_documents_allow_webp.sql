-- ---------------------------------------------------------------------------
-- The documents bucket accepts webp
-- ---------------------------------------------------------------------------
-- Every layer above Storage already allowed a webp headshot: the client's
-- validator (client/src/lib/documents.ts), the extension allowlist the Worker
-- checks paths against (UPLOAD_EXTENSIONS in server/src/authz/policies.ts), the
-- content-type map that writes the documents row (server/src/data/applications.ts)
-- and the field's own helper text. The bucket did not, so a .webp headshot was
-- validated, granted a signed upload URL, and then refused by Storage on MIME —
-- surfacing as a bare "Upload failed" with nothing the applicant could act on.
--
-- `avatars` has accepted webp since 20260908140000; this brings `documents`
-- level with it and with the code that already assumed it.
--
-- An update, not an insert: schema.sql creates the bucket with
-- `on conflict (id) do nothing`, so re-running that insert against an existing
-- deployment is a no-op and would leave the MIME list untouched.
update storage.buckets
set allowed_mime_types = array['application/pdf', 'image/png', 'image/jpeg', 'image/webp']
where id = 'documents';

-- ===========================================================================
-- Storage bucket format/limit test.
--
-- Guards the gap migration 20260928000000 closed. The formats a photo upload
-- may use are stated in five places that nothing compares:
--
--   client/src/lib/imageUploads.ts     what the browser validates
--   UPLOAD_EXTENSIONS (authz/policies) what path extensions the Worker signs
--   CONTENT_TYPES (data/applications)  what content_type the row records
--   BUCKET_IMAGE_TYPES (queue/docSync) which types the doc-sync consumer
--                                      uploads as served, rather than swapping
--                                      for Drive's JPEG rendition
--   storage.buckets.allowed_mime_types what Storage will actually accept
--
-- Only the last one is enforcement, and it is checked at the PUT — after the
-- Worker has already signed the upload URL. webp was allowed by the first three
-- for months while `documents` refused it, so a .webp headshot passed validation
-- and then failed with a bare "Upload failed" the applicant could do nothing
-- with. This test is the comparison that was missing.
--
-- Read-only, but wrapped for symmetry with the other suites.
-- ===========================================================================

begin;

do $$
declare
  v_doc_types   text[];
  v_avatar_types text[];
  v_doc_limit   bigint;
  v_public      boolean;
begin
  select allowed_mime_types, file_size_limit, public
    into v_doc_types, v_doc_limit, v_public
    from storage.buckets where id = 'documents';

  if v_doc_types is null then
    raise exception '[FAIL] the documents bucket is missing, or has no mime allowlist';
  end if;

  -- Resumes are PDF; headshots are the three renderable web image formats.
  -- HEIC is deliberately absent: no browser can display it, so accepting the
  -- bytes would only move the failure to the review screen, where nobody can
  -- fix it. The client names it in its rejection instead.
  if not (v_doc_types @> array['application/pdf', 'image/png', 'image/jpeg', 'image/webp']) then
    raise exception '[FAIL] documents bucket is missing a required format; has %', v_doc_types;
  end if;

  if v_doc_types && array['image/heic', 'image/heif', 'image/svg+xml'] then
    raise exception '[FAIL] documents bucket accepts an undisplayable or scriptable format: %', v_doc_types;
  end if;

  -- The client caps PDFs at 10MB (MAX_PDF_SIZE) and refuses anything larger
  -- before it reaches Storage; a smaller bucket limit would make that a lie.
  if v_doc_limit <> 10485760 then
    raise exception '[FAIL] documents bucket limit is %, expected 10485760 to match MAX_PDF_SIZE', v_doc_limit;
  end if;

  -- Private is the whole basis of name-blinding: reads go through short-lived
  -- signed URLs the Worker issues, never a permanent public link.
  if v_public then
    raise exception '[FAIL] the documents bucket is public; blind-review objects would be world-readable';
  end if;

  -- The two photo paths must accept the same formats, or a staff member and an
  -- applicant get different answers for the same file.
  select allowed_mime_types into v_avatar_types
    from storage.buckets where id = 'avatars';

  if not (v_avatar_types @> array['image/png', 'image/jpeg', 'image/webp']) then
    raise exception '[FAIL] avatars bucket is missing a required image format; has %', v_avatar_types;
  end if;

  raise notice '[PASS] documents accepts %, avatars accepts %', v_doc_types, v_avatar_types;
end
$$;

rollback;

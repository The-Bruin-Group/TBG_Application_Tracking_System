-- 031 — Drop overly restrictive unique constraint on documents.storage_path
--
-- Background:
-- The `documents` table has `unique (application_id, kind)` which correctly ensures
-- that each application has at most 1 standard resume, 1 name-blocked resume, and 1 headshot.
--
-- The additional constraint `documents_storage_path_key` (unique on `storage_path`)
-- causes unexpected failures if an applicant re-applies across cycles, if fallback
-- placeholder paths are referenced, or if a submission retry occurs.
--
-- This migration drops `documents_storage_path_key` while retaining the canonical
-- `unique (application_id, kind)` business constraint and foreign key cascades.

begin;

alter table public.documents drop constraint if exists documents_storage_path_key;

commit;

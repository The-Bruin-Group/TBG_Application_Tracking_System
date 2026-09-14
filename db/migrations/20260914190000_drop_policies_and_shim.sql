-- Stage 4c: the RLS policies, the storage policies, the helpers and the
-- stage-0 shim go.
--
-- Since 4a no browser role can reach anything in schema public, so no policy
-- here can be evaluated for one: every read and write is the Worker's, with the
-- service key, which bypasses RLS. The policies were a second copy of the
-- Worker's rules; they go, and RLS stays ENABLED on every table with none left.
-- With no policies RLS lets nothing through, so a client role granted a table
-- by mistake would still read no row and change none.
--
-- The eight storage.objects policies (documents_bucket_*, avatars_bucket_*)
-- let browser sessions reach files directly. The Worker hands out signed URLs
-- instead, and a signed upload or download is checked against its token, not
-- a policy (verified on a local stack before and after this migration). They
-- are dropped by name: Supabase owns storage.objects, and any policy not ours
-- is left alone.
--
-- Then the helpers only those policies used: current_role_is, is_staff and
-- reviewer_may_see_names (both versions) — and is_service_role, the stage-0
-- shim (20260911120000) that made the service role count as admin and staff.
-- 3c took the checks out of the functions, 3d the triggers, 4b the views, so
-- nothing else calls them. They are dropped without CASCADE: should anything
-- unexpected still depend on one, this fails and rolls back rather than taking
-- that object with it.
--
-- db/schema.sql no longer defines any of them.

begin;

do $$
declare
  r record;
begin
  for r in select tablename, policyname from pg_policies where schemaname = 'public' loop
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;
end;
$$;

drop policy if exists documents_bucket_read   on storage.objects;
drop policy if exists documents_bucket_insert on storage.objects;
drop policy if exists documents_bucket_update on storage.objects;
drop policy if exists documents_bucket_delete on storage.objects;
drop policy if exists avatars_bucket_read     on storage.objects;
drop policy if exists avatars_bucket_insert   on storage.objects;
drop policy if exists avatars_bucket_update   on storage.objects;
drop policy if exists avatars_bucket_delete   on storage.objects;

drop function if exists reviewer_may_see_names(uuid);
drop function if exists reviewer_may_see_names();
drop function if exists is_staff();
drop function if exists current_role_is(role);
drop function if exists is_service_role();

commit;

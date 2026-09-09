-- Migration: staff profile photos.
--
-- Deliberately a SEPARATE bucket from `documents`. That bucket's policies are
-- the storage half of applicant name-blinding (migration 013) — a member may
-- read only `name_blocked_resume` there, and getting that wrong leaks applicant
-- identity during the resume round, not just a photo. Staff headshots have
-- nothing to do with blinding, so they get their own bucket and their own two
-- rules rather than another branch inside those predicates.
--
-- Path convention, mirroring the `{owner}/{kind}.{ext}` shape 013 established:
--
--     staff/{user_id}.{ext}
--
-- The user_id is the second segment, which is what lets the write policies pin
-- an object to its owner.

begin;

-- ---------------------------------------------------------------------------
-- 1. Where the path is recorded
-- ---------------------------------------------------------------------------

alter table users add column if not exists avatar_path text;

comment on column users.avatar_path is
  'Object name in the `avatars` bucket, or null. Set via update_own_avatar().';

-- ---------------------------------------------------------------------------
-- 2. The bucket
-- ---------------------------------------------------------------------------
-- Private, like `documents`: reads go through short-lived signed URLs rather
-- than a permanent public link, so a headshot of a real person is not fetchable
-- by anyone who ever saw the URL. 5 MiB matches the client-side image cap.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'avatars',
  'avatars',
  false,
  5242880,
  array['image/png', 'image/jpeg', 'image/webp']
)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- 3. Read — any active staff member
-- ---------------------------------------------------------------------------
-- Rosters, reviewer labels and the deliberation screen all show colleagues, so
-- there is no narrower useful rule. Applicants get nothing here.
drop policy if exists avatars_bucket_read on storage.objects;
create policy avatars_bucket_read on storage.objects for select
  using (bucket_id = 'avatars' and public.is_staff());

-- ---------------------------------------------------------------------------
-- 4. Write — your own object, and only yours
-- ---------------------------------------------------------------------------
-- The regex pins the path to `staff/{uuid}.{ext}`, which both enforces the
-- convention and makes the ::uuid cast safe. Without the auth.uid() check a
-- member could upsert over a colleague's photo.
--
-- Split into insert/update/delete rather than `for all`, so this predicate is
-- never OR-ed into the SELECT policy above.
drop policy if exists avatars_bucket_insert on storage.objects;
create policy avatars_bucket_insert on storage.objects for insert
  with check (
    bucket_id = 'avatars'
    and name ~ '^staff/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.(png|jpg|jpeg|webp)$'
    and public.is_staff()
    and split_part(split_part(name, '/', 2), '.', 1)::uuid = auth.uid()
  );

drop policy if exists avatars_bucket_update on storage.objects;
create policy avatars_bucket_update on storage.objects for update
  using (
    bucket_id = 'avatars'
    and name ~ '^staff/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.(png|jpg|jpeg|webp)$'
    and public.is_staff()
    and split_part(split_part(name, '/', 2), '.', 1)::uuid = auth.uid()
  )
  with check (
    bucket_id = 'avatars'
    and name ~ '^staff/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.(png|jpg|jpeg|webp)$'
    and public.is_staff()
    and split_part(split_part(name, '/', 2), '.', 1)::uuid = auth.uid()
  );

-- Removing your own photo is how "remove photo" works, so it is the same rule.
drop policy if exists avatars_bucket_delete on storage.objects;
create policy avatars_bucket_delete on storage.objects for delete
  using (
    bucket_id = 'avatars'
    and name ~ '^staff/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.(png|jpg|jpeg|webp)$'
    and public.is_staff()
    and split_part(split_part(name, '/', 2), '.', 1)::uuid = auth.uid()
  );

-- ---------------------------------------------------------------------------
-- 5. Recording the path
-- ---------------------------------------------------------------------------
-- Same reasoning as update_own_name: `users` has an admin-only write policy, and
-- widening it to "your own row" would also expose email and ucla_uid. This
-- writes one column, and validates that the path names the caller's own object
-- so the column cannot be pointed at a colleague's photo.
create or replace function update_own_avatar(p_path text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_path text := nullif(btrim(coalesce(p_path, '')), '');
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  if not is_staff() then
    raise exception 'only club members and admins can set a profile photo'
      using errcode = '42501';
  end if;

  -- null clears the photo.
  if v_path is not null then
    if v_path !~ '^staff/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.(png|jpg|jpeg|webp)$' then
      raise exception 'avatar path must be staff/{your user id}.{png|jpg|jpeg|webp}'
        using errcode = '22023';
    end if;

    if split_part(split_part(v_path, '/', 2), '.', 1)::uuid <> auth.uid() then
      raise exception 'avatar path does not belong to you' using errcode = '42501';
    end if;
  end if;

  update users set avatar_path = v_path where id = auth.uid();
end;
$$;

revoke all on function update_own_avatar(text) from public, anon;
grant execute on function update_own_avatar(text) to authenticated;

comment on function update_own_avatar(text) is
  'Points a staff member''s profile photo at their own object in the avatars '
  'bucket, or clears it when passed null.';

commit;

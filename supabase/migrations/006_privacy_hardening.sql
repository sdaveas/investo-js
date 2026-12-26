-- Privacy hardening for user-uploaded screenshots.
--
-- Screenshots stay readable by URL so share links keep working, but:
--   * uploads require a signed-in user and go into a per-user folder (the "capability" is the unguessable UUID in the URL)
--   * there is no SELECT policy, so clients cannot list the bucket
--   * only the owner can delete their files

insert into storage.buckets (id, name, public)
values ('screenshots', 'screenshots', true)
on conflict (id) do update set public = true;

-- Remove any pre-existing (likely permissive) policies scoped to this bucket.
do $$
declare p record;
begin
  for p in
    select policyname
    from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and (coalesce(qual, '') ilike '%screenshots%' or coalesce(with_check, '') ilike '%screenshots%')
  loop
    execute format('drop policy %I on storage.objects', p.policyname);
  end loop;
end $$;

create policy "screenshots insert own folder"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'screenshots'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- Guests (no account) can still create share links, but only under guest/ with
-- an unguessable UUID name; no listing and no overwrite.
create policy "screenshots insert guest folder"
  on storage.objects for insert
  to anon
  with check (
    bucket_id = 'screenshots'
    and name ~ '^guest/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$'
  );

create policy "screenshots delete own folder"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'screenshots'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

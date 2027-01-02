-- NEO Blog: the store for the images of posts. Anyone who has an image's address can open it (a post's readers must);
-- only the blog's staff can add one, and only images of up to 5 MB.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('neo-blog', 'neo-blog', true, 5242880, array['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "neo blog images add" on storage.objects;
create policy "neo blog images add" on storage.objects for insert to authenticated
  with check (bucket_id = 'neo-blog' and public.neo_blog_role() is not null);
drop policy if exists "neo blog images list" on storage.objects;
create policy "neo blog images list" on storage.objects for select to authenticated
  using (bucket_id = 'neo-blog' and public.neo_blog_role() is not null);
drop policy if exists "neo blog images remove" on storage.objects;
create policy "neo blog images remove" on storage.objects for delete to authenticated
  using (bucket_id = 'neo-blog' and (public.neo_blog_role() = 'admin' or owner = auth.uid()));

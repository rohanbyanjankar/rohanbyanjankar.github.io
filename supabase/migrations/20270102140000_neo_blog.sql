-- NEO Blog: posts written by authors, reviewed and published by editors and administrators.
-- While it is being tested only administrators can use it: neo_blog_settings.staff_open lets authors and editors in,
-- and public_open lets visitors read what is published. Both start closed and only an administrator can change them.

create table if not exists public.neo_blog_settings (
  id boolean primary key default true check (id),
  staff_open boolean not null default false,
  public_open boolean not null default false,
  updated_at timestamptz not null default now()
);
insert into public.neo_blog_settings (id) values (true) on conflict (id) do nothing;
alter table public.neo_blog_settings enable row level security;
revoke all on public.neo_blog_settings from anon, authenticated;

-- An author or an editor is a contributor the administrator has given that part.
alter table public.observatory_members add column if not exists blog_role text check (blog_role in ('author', 'editor'));

create or replace function public.neo_blog_role() returns text
language sql stable security definer set search_path to 'public' as $$
  select case
    when auth.uid() is null then null
    when public.is_admin() then 'admin'
    when not (select s.staff_open from public.neo_blog_settings s) then null
    else (select m.blog_role from public.observatory_members m where m.user_id = auth.uid() and m.active)
  end
$$;
revoke all on function public.neo_blog_role() from public, anon;
grant execute on function public.neo_blog_role() to authenticated;

create table if not exists public.neo_posts (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{2,90}$'),
  kind text not null default 'article' check (kind in ('article', 'vlog')),
  title text not null check (char_length(title) between 3 and 200),
  summary text not null default '' check (char_length(summary) <= 500),
  body text not null default '' check (char_length(body) <= 200000),
  cover_url text check (cover_url is null or (char_length(cover_url) <= 600 and cover_url ~ '^https://')),
  tags text[] not null default '{}' check (cardinality(tags) <= 12),
  lang text not null default 'en' check (lang in ('en', 'ne')),
  series text check (series is null or char_length(series) <= 120),
  episode integer check (episode is null or episode between 1 and 9999),
  video_id text check (video_id is null or video_id ~ '^[A-Za-z0-9_-]{6,20}$'),
  status text not null default 'draft' check (status in ('draft', 'submitted', 'changes', 'published', 'withdrawn')),
  author_id uuid not null default auth.uid() references auth.users(id),
  author_name text not null default '' check (char_length(author_name) <= 120),
  review_note text check (review_note is null or char_length(review_note) <= 2000),
  reviewed_by uuid,
  reviewed_at timestamptz,
  submitted_at timestamptz,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists neo_posts_status_published on public.neo_posts (status, published_at desc);
create index if not exists neo_posts_author on public.neo_posts (author_id);

create table if not exists public.neo_post_versions (
  id bigint generated always as identity primary key,
  post_id uuid not null references public.neo_posts(id) on delete cascade,
  saved_at timestamptz not null default now(),
  saved_by uuid,
  saved_by_email text,
  status text not null,
  title text not null,
  body text not null
);
create index if not exists neo_post_versions_post on public.neo_post_versions (post_id, saved_at desc);

-- Who may do what is decided here, whatever a page sends.
create or replace function public.neo_posts_guard() returns trigger
language plpgsql security definer set search_path to 'public' as $$
declare
  role text := public.neo_blog_role();
  editor boolean := role in ('admin', 'editor');
begin
  if role is null then
    raise exception 'NEO Blog is not open to this account' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    new.id := gen_random_uuid();
    new.author_id := auth.uid();
    new.status := 'draft';
    new.created_at := now(); new.updated_at := now();
    new.submitted_at := null; new.published_at := null; new.reviewed_by := null; new.reviewed_at := null; new.review_note := null;
    if coalesce(btrim(new.author_name), '') = '' or not editor then
      new.author_name := coalesce((select nullif(btrim(m.name), '') from public.observatory_members m where m.user_id = auth.uid()),
                                  nullif(btrim(new.author_name), ''), split_part(coalesce(auth.jwt() ->> 'email', 'author'), '@', 1));
    end if;
    return new;
  end if;
  -- an update
  new.id := old.id; new.created_at := old.created_at; new.author_id := old.author_id; new.updated_at := now();
  if not editor then
    if old.author_id <> auth.uid() then
      raise exception 'Only the author or an editor can change this post' using errcode = '42501';
    end if;
    new.author_name := old.author_name; new.review_note := old.review_note; new.reviewed_by := old.reviewed_by; new.reviewed_at := old.reviewed_at;
    new.published_at := old.published_at;
    if new.status is distinct from old.status and not ((old.status in ('draft', 'changes') and new.status = 'submitted') or (old.status = 'submitted' and new.status = 'draft')) then
      raise exception 'An author can submit a draft for review or take a submission back; publishing is for editors' using errcode = '42501';
    end if;
    if old.status not in ('draft', 'changes') and (new.title, new.summary, new.body, new.slug, new.kind, new.cover_url, new.tags, new.lang, new.series, new.episode, new.video_id)
         is distinct from (old.title, old.summary, old.body, old.slug, old.kind, old.cover_url, old.tags, old.lang, old.series, old.episode, old.video_id) then
      raise exception 'A post under review or published can only be changed by an editor; take it back to draft first' using errcode = '42501';
    end if;
  else
    if new.status is distinct from old.status then
      new.reviewed_by := auth.uid(); new.reviewed_at := now();
    end if;
  end if;
  if new.status = 'submitted' and old.status is distinct from 'submitted' then new.submitted_at := now(); end if;
  if new.status = 'published' and old.status is distinct from 'published' then new.published_at := coalesce(old.published_at, now()); end if;
  if new.status = 'published' and (char_length(btrim(new.body)) < 20 and new.video_id is null) then
    raise exception 'A post needs some text, or a video, before it is published' using errcode = '23514';
  end if;
  return new;
end $$;

create or replace function public.neo_posts_keep_version() returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  if tg_op = 'INSERT' or (new.title, new.body, new.status) is distinct from (old.title, old.body, old.status) then
    insert into public.neo_post_versions (post_id, saved_by, saved_by_email, status, title, body)
    values (new.id, auth.uid(), auth.jwt() ->> 'email', new.status, new.title, new.body);
    -- a long afternoon of autosaves would fill the table: the newest 60 versions of a post are kept
    delete from public.neo_post_versions v where v.post_id = new.id and v.id not in
      (select k.id from public.neo_post_versions k where k.post_id = new.id order by k.saved_at desc, k.id desc limit 60);
  end if;
  if tg_op = 'UPDATE' and new.status is distinct from old.status then
    perform public.observatory_log('neo_blog_status', jsonb_build_object('post', new.id, 'slug', new.slug, 'from', old.status, 'to', new.status));
  end if;
  return null;
end $$;

drop trigger if exists neo_posts_guard on public.neo_posts;
create trigger neo_posts_guard before insert or update on public.neo_posts for each row execute function public.neo_posts_guard();
drop trigger if exists neo_posts_keep_version on public.neo_posts;
create trigger neo_posts_keep_version after insert or update on public.neo_posts for each row execute function public.neo_posts_keep_version();
revoke all on function public.neo_posts_guard() from public, anon, authenticated;
revoke all on function public.neo_posts_keep_version() from public, anon, authenticated;

alter table public.neo_posts enable row level security;
alter table public.neo_post_versions enable row level security;
revoke all on public.neo_posts, public.neo_post_versions from anon, authenticated;
grant select, insert, update, delete on public.neo_posts to authenticated;
grant select on public.neo_post_versions to authenticated;

drop policy if exists "neo posts staff read" on public.neo_posts;
create policy "neo posts staff read" on public.neo_posts for select to authenticated
  using (public.neo_blog_role() in ('admin', 'editor') or (public.neo_blog_role() = 'author' and author_id = auth.uid()));
drop policy if exists "neo posts staff write" on public.neo_posts;
create policy "neo posts staff write" on public.neo_posts for insert to authenticated
  with check (public.neo_blog_role() is not null);
drop policy if exists "neo posts staff change" on public.neo_posts;
create policy "neo posts staff change" on public.neo_posts for update to authenticated
  using (public.neo_blog_role() in ('admin', 'editor') or (public.neo_blog_role() = 'author' and author_id = auth.uid()))
  with check (public.neo_blog_role() is not null);
drop policy if exists "neo posts remove" on public.neo_posts;
create policy "neo posts remove" on public.neo_posts for delete to authenticated
  using (public.neo_blog_role() = 'admin' or (public.neo_blog_role() in ('author', 'editor') and author_id = auth.uid() and status = 'draft'));
drop policy if exists "neo versions staff read" on public.neo_post_versions;
create policy "neo versions staff read" on public.neo_post_versions for select to authenticated
  using (public.neo_blog_role() is not null and exists (select 1 from public.neo_posts p where p.id = post_id));

-- What readers get: published posts only, and only the fields a reader is shown. Visitors are answered once the blog is opened.
create or replace function public.neo_blog_published(p_slug text default null) returns jsonb
language sql stable security definer set search_path to 'public' as $$
  select case when not ((select s.public_open from public.neo_blog_settings s) or public.neo_blog_role() is not null) then '[]'::jsonb
  else coalesce((select jsonb_agg(to_jsonb(r) order by r.published_at desc) from (
    select p.slug, p.kind, p.title, p.summary, p.cover_url, p.tags, p.lang, p.series, p.episode, p.video_id, p.author_name, p.published_at, p.updated_at,
           case when p_slug is not null then p.body end as body
    from public.neo_posts p
    where p.status = 'published' and (p_slug is null or p.slug = p_slug)
    order by p.published_at desc limit 300) r), '[]'::jsonb) end
$$;
revoke all on function public.neo_blog_published(text) from public;
grant execute on function public.neo_blog_published(text) to anon, authenticated;

-- The administrator's switches.
create or replace function public.neo_blog_state() returns jsonb
language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object('role', public.neo_blog_role(), 'staff_open', s.staff_open, 'public_open', s.public_open) from public.neo_blog_settings s
$$;
revoke all on function public.neo_blog_state() from public, anon;
grant execute on function public.neo_blog_state() to authenticated;

create or replace function public.neo_blog_set_open(p_staff boolean, p_public boolean) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
begin
  if not public.is_admin() then raise exception 'Only an administrator can open or close NEO Blog' using errcode = '42501'; end if;
  update public.neo_blog_settings set staff_open = coalesce(p_staff, staff_open), public_open = coalesce(p_public, public_open), updated_at = now() where id;
  perform public.observatory_log('neo_blog_open', jsonb_build_object('staff', p_staff, 'public', p_public));
  return public.neo_blog_state();
end $$;
revoke all on function public.neo_blog_set_open(boolean, boolean) from public, anon;
grant execute on function public.neo_blog_set_open(boolean, boolean) to authenticated;

create or replace function public.neo_blog_set_role(p_user uuid, p_role text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
begin
  if not public.is_admin() then raise exception 'Only an administrator can name authors and editors' using errcode = '42501'; end if;
  if p_role is not null and p_role not in ('author', 'editor') then raise exception 'The part is author, editor or none'; end if;
  update public.observatory_members set blog_role = p_role where user_id = p_user;
  if not found then raise exception 'This account is not a contributor: add the person as a contributor first'; end if;
  perform public.observatory_log('neo_blog_role', jsonb_build_object('user', p_user, 'role', p_role));
  return jsonb_build_object('user', p_user, 'role', p_role);
end $$;
revoke all on function public.neo_blog_set_role(uuid, text) from public, anon;
grant execute on function public.neo_blog_set_role(uuid, text) to authenticated;

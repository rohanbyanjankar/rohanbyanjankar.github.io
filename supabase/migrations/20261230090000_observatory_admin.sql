-- Nepal Economic Observatory: administrator tools.
-- Run this once in the Supabase SQL Editor. It is safe to run again.
--
-- It adds what the Administrator page needs: "run now" requests and update schedules (read by the update
-- scheduler in GitHub Actions), contributors, publications added by hand, a site notice and an activity log.
-- Nothing here changes an existing table, policy or role: administrators are still the accounts whose
-- profile role is admin (public.is_admin()), and contributors get rights on the Observatory only.
-- Every change goes through one of the functions below, which checks who is asking and records it.

-- ------------------------------------------------------------------ tables
create table if not exists public.observatory_jobs (
  job text primary key check (job ~ '^[a-z][a-z_]{1,30}$'),
  frequency text not null default 'daily'
    check (frequency in ('every_3_hours','every_6_hours','twice_daily','daily','every_2_days','weekly','paused')),
  at_time text not null default '07:15' check (at_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  at_time_2 text check (at_time_2 is null or at_time_2 ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  weekday smallint not null default 0 check (weekday between 0 and 6),          -- 0 is Monday
  updated_at timestamptz not null default now(),
  updated_by text
);

create table if not exists public.observatory_run_requests (
  id bigint generated always as identity primary key,
  job text not null check (job ~ '^[a-z][a-z_]{1,30}$'),
  requested_by uuid references auth.users(id) on delete set null,
  requested_email text,
  requested_at timestamptz not null default now(),
  status text not null default 'queued' check (status in ('queued','started','skipped','expired','failed')),
  handled_at timestamptz,
  note text,
  run_url text
);
create index if not exists observatory_run_requests_status_idx on public.observatory_run_requests(status, requested_at);

create table if not exists public.observatory_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  name text check (name is null or char_length(name) <= 120),
  credit boolean not null default false,          -- show the name in the site's credits
  active boolean not null default true,
  added_by text,
  added_at timestamptz not null default now()
);

create table if not exists public.observatory_publications (
  id bigint generated always as identity primary key,
  title text not null check (char_length(title) between 4 and 400),
  title_en text check (title_en is null or char_length(title_en) <= 400),
  agency text not null check (char_length(agency) between 2 and 120),
  category text check (category is null or char_length(category) <= 120),
  published date,
  url text not null unique check (char_length(url) <= 1000 and url ~ '^https?://[^[:space:]]+$'),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  submitted_by uuid references auth.users(id) on delete set null,
  submitted_email text,
  submitted_at timestamptz not null default now(),
  reviewed_by text,
  reviewed_at timestamptz,
  note text check (note is null or char_length(note) <= 500)
);
create index if not exists observatory_publications_status_idx on public.observatory_publications(status, submitted_at desc);

create table if not exists public.observatory_settings (
  key text primary key check (key ~ '^[a-z][a-z_]{1,30}$'),
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by text
);

create table if not exists public.observatory_activity (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor uuid,
  actor_email text,
  action text not null,
  detail jsonb not null default '{}'::jsonb
);
create index if not exists observatory_activity_at_idx on public.observatory_activity(at desc);

-- ------------------------------------------------------------------ who is asking
create or replace function public.observatory_role() returns text
language sql stable security definer set search_path = public as $$
  select case
    when auth.uid() is null then null
    when public.is_admin() then 'admin'
    when exists (select 1 from public.observatory_members m where m.user_id = auth.uid() and m.active) then 'contributor'
    else null end
$$;

create or replace function public.observatory_log(p_action text, p_detail jsonb) returns void
language sql security definer set search_path = public as $$
  insert into public.observatory_activity(actor, actor_email, action, detail)
  values (auth.uid(), auth.jwt() ->> 'email', p_action, coalesce(p_detail, '{}'::jsonb))
$$;

-- ------------------------------------------------------------------ access rules
-- Signed-in people may read what their role allows. Nobody writes to these tables directly: there are no
-- insert, update or delete grants, so every change goes through a function below.
alter table public.observatory_jobs enable row level security;
alter table public.observatory_run_requests enable row level security;
alter table public.observatory_members enable row level security;
alter table public.observatory_publications enable row level security;
alter table public.observatory_settings enable row level security;
alter table public.observatory_activity enable row level security;

drop policy if exists "observatory jobs read" on public.observatory_jobs;
create policy "observatory jobs read" on public.observatory_jobs for select to authenticated
  using (public.observatory_role() is not null);

drop policy if exists "observatory requests admin read" on public.observatory_run_requests;
create policy "observatory requests admin read" on public.observatory_run_requests for select to authenticated
  using (public.is_admin());

drop policy if exists "observatory members read" on public.observatory_members;
create policy "observatory members read" on public.observatory_members for select to authenticated
  using (public.is_admin() or user_id = auth.uid());

drop policy if exists "observatory publications public read" on public.observatory_publications;
create policy "observatory publications public read" on public.observatory_publications for select to anon, authenticated
  using (status = 'approved');
drop policy if exists "observatory publications own or admin read" on public.observatory_publications;
create policy "observatory publications own or admin read" on public.observatory_publications for select to authenticated
  using (public.is_admin() or submitted_by = auth.uid());

drop policy if exists "observatory settings admin read" on public.observatory_settings;
create policy "observatory settings admin read" on public.observatory_settings for select to authenticated
  using (public.is_admin());

drop policy if exists "observatory activity admin read" on public.observatory_activity;
create policy "observatory activity admin read" on public.observatory_activity for select to authenticated
  using (public.is_admin());

revoke all on public.observatory_jobs, public.observatory_run_requests, public.observatory_members,
  public.observatory_publications, public.observatory_settings, public.observatory_activity from public, anon, authenticated;
grant select on public.observatory_jobs, public.observatory_run_requests, public.observatory_members,
  public.observatory_publications, public.observatory_settings, public.observatory_activity to authenticated;
-- Approved publications are public documents; the publications update reads them without signing in.
grant select (id, title, title_en, agency, category, published, url, status, submitted_at) on public.observatory_publications to anon;

-- ------------------------------------------------------------------ updates: run now, schedule
create or replace function public.observatory_request_run(p_job text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_recent integer;
begin
  if not public.is_admin() then raise exception 'Administrator permission required'; end if;
  if p_job is null or p_job !~ '^[a-z][a-z_]{1,30}$' then raise exception 'Unknown update job'; end if;
  if exists (select 1 from public.observatory_run_requests where job = p_job and status = 'queued') then
    return jsonb_build_object('ok', true, 'already', true);
  end if;
  select count(*) into v_recent from public.observatory_run_requests
   where job = p_job and requested_at > now() - interval '24 hours' and status in ('queued','started');
  if v_recent >= 8 then
    raise exception 'This update has been started 8 times in the last 24 hours. Try again later, out of courtesy to the source sites.';
  end if;
  insert into public.observatory_run_requests(job, requested_by, requested_email)
  values (p_job, auth.uid(), auth.jwt() ->> 'email');
  perform public.observatory_log('run_requested', jsonb_build_object('job', p_job));
  return jsonb_build_object('ok', true, 'already', false);
end $$;

create or replace function public.observatory_set_schedule(
  p_job text, p_frequency text, p_at text, p_at2 text default null, p_weekday integer default 0
) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Administrator permission required'; end if;
  if p_job is null or p_job !~ '^[a-z][a-z_]{1,30}$' then raise exception 'Unknown update job'; end if;
  if p_frequency is null or p_frequency not in ('every_3_hours','every_6_hours','twice_daily','daily','every_2_days','weekly','paused') then
    raise exception 'Choose one of the listed frequencies';
  end if;
  if p_at is null or p_at !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then raise exception 'Give the time as HH:MM, Nepal time'; end if;
  if p_at2 is not null and p_at2 !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then raise exception 'Give the second time as HH:MM, Nepal time'; end if;
  if p_frequency = 'twice_daily' and (p_at2 is null or p_at2 = p_at) then raise exception 'Twice a day needs two different times'; end if;
  if p_weekday is null or p_weekday not between 0 and 6 then raise exception 'Choose a day of the week'; end if;
  insert into public.observatory_jobs(job, frequency, at_time, at_time_2, weekday, updated_at, updated_by)
  values (p_job, p_frequency, p_at, case when p_frequency = 'twice_daily' then p_at2 end, p_weekday, now(), auth.jwt() ->> 'email')
  on conflict (job) do update set frequency = excluded.frequency, at_time = excluded.at_time, at_time_2 = excluded.at_time_2,
    weekday = excluded.weekday, updated_at = now(), updated_by = excluded.updated_by;
  perform public.observatory_log('schedule_changed', jsonb_build_object('job', p_job, 'frequency', p_frequency, 'at', p_at,
    'at2', case when p_frequency = 'twice_daily' then p_at2 end, 'weekday', case when p_frequency = 'weekly' then p_weekday end));
  return jsonb_build_object('ok', true);
end $$;

-- ------------------------------------------------------------------ contributors
-- A contributor is an existing account of this project. Create or invite the account under
-- Authentication > Users first; this function never creates accounts or changes a profile role.
create or replace function public.observatory_add_contributor(p_email text, p_name text default null, p_credit boolean default false)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_user auth.users%rowtype; v_email text := lower(btrim(coalesce(p_email, '')));
begin
  if not public.is_admin() then raise exception 'Administrator permission required'; end if;
  if v_email = '' then raise exception 'Enter the email address of the account'; end if;
  select * into v_user from auth.users u where lower(u.email) = v_email limit 1;
  if v_user.id is null then
    raise exception 'No account has this email address yet. Create or invite it under Authentication > Users in Supabase, then add it here.';
  end if;
  if v_user.email_confirmed_at is null then
    raise exception 'This account has not confirmed its email address yet.';
  end if;
  insert into public.observatory_members(user_id, email, name, credit, active, added_by)
  values (v_user.id, v_email, nullif(btrim(coalesce(p_name, '')), ''), coalesce(p_credit, false), true, auth.jwt() ->> 'email')
  on conflict (user_id) do update set name = excluded.name, credit = excluded.credit, active = true;
  perform public.observatory_log('contributor_added', jsonb_build_object('email', v_email, 'credit', coalesce(p_credit, false)));
  return jsonb_build_object('ok', true, 'user_id', v_user.id);
end $$;

create or replace function public.observatory_update_contributor(p_user uuid, p_name text, p_credit boolean, p_active boolean)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_email text;
begin
  if not public.is_admin() then raise exception 'Administrator permission required'; end if;
  update public.observatory_members set name = nullif(btrim(coalesce(p_name, '')), ''), credit = coalesce(p_credit, false),
    active = coalesce(p_active, true) where user_id = p_user returning email into v_email;
  if v_email is null then raise exception 'This contributor is not on the list'; end if;
  perform public.observatory_log('contributor_changed', jsonb_build_object('email', v_email, 'credit', coalesce(p_credit, false), 'active', coalesce(p_active, true)));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.observatory_remove_contributor(p_user uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_email text;
begin
  if not public.is_admin() then raise exception 'Administrator permission required'; end if;
  delete from public.observatory_members where user_id = p_user returning email into v_email;
  if v_email is null then raise exception 'This contributor is not on the list'; end if;
  perform public.observatory_log('contributor_removed', jsonb_build_object('email', v_email));
  return jsonb_build_object('ok', true);
end $$;

-- Contributors and administrators may improve how an indicator is described. Hiding an indicator and
-- changing how its figures are treated stay with administrators.
create or replace function public.observatory_edit_indicator(
  p_id text, p_name text, p_description text, p_terms text, p_review text, p_note text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_found text;
begin
  if public.observatory_role() is null then raise exception 'Sign in as a contributor or an administrator'; end if;
  if p_name is null or char_length(btrim(p_name)) not between 2 and 300 then raise exception 'The name needs 2 to 300 characters'; end if;
  if char_length(coalesce(p_description, '')) > 4000 then raise exception 'The definition is too long'; end if;
  if char_length(coalesce(p_terms, '')) > 600 then raise exception 'Too many search words'; end if;
  if char_length(coalesce(p_note, '')) > 600 then raise exception 'The review note is too long'; end if;
  if p_review is null or p_review not in ('approved','needs_review') then raise exception 'Choose a review status'; end if;
  update public.macro_series set display_name = btrim(p_name), description = btrim(coalesce(p_description, '')),
    search_terms = btrim(coalesce(p_terms, '')), review_status = p_review, review_note = btrim(coalesce(p_note, '')),
    metadata_updated_at = now()
  where id = p_id returning id into v_found;
  if v_found is null then raise exception 'This indicator does not exist'; end if;
  perform public.observatory_log('indicator_edited', jsonb_build_object('id', p_id, 'name', btrim(p_name), 'review', p_review));
  return jsonb_build_object('ok', true);
end $$;

-- Administrators only: hide or show an indicator, and say how its figures are treated. Empty arguments are left as they are.
create or replace function public.observatory_admin_indicator(
  p_id text, p_active boolean default null, p_nature text default null, p_type text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_found text;
begin
  if not public.is_admin() then raise exception 'Administrator permission required'; end if;
  if p_nature is not null and p_nature not in ('auto','monthly','cumulative','stock') then raise exception 'Choose one of the listed data natures'; end if;
  if p_type is not null and p_type not in ('numerical','index') then raise exception 'Choose one of the listed value types'; end if;
  update public.macro_series set is_active = coalesce(p_active, is_active), data_nature = coalesce(p_nature, data_nature),
    variable_type = coalesce(p_type, variable_type), metadata_updated_at = now()
  where id = p_id returning id into v_found;
  if v_found is null then raise exception 'This indicator does not exist'; end if;
  perform public.observatory_log(case when p_active is false then 'indicator_hidden' when p_active is true then 'indicator_shown' else 'indicator_treatment_changed' end,
    jsonb_build_object('id', p_id, 'nature', p_nature, 'type', p_type));
  return jsonb_build_object('ok', true);
end $$;

-- ------------------------------------------------------------------ publications added by hand
create or replace function public.observatory_submit_publication(
  p_title text, p_title_en text, p_agency text, p_category text, p_published date, p_url text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_role text := public.observatory_role(); v_id bigint; v_status text;
begin
  if v_role is null then raise exception 'Sign in as a contributor or an administrator'; end if;
  if p_title is null or char_length(btrim(p_title)) not between 4 and 400 then raise exception 'The title needs 4 to 400 characters'; end if;
  if char_length(coalesce(p_title_en, '')) > 400 then raise exception 'The English name is too long'; end if;
  if p_agency is null or char_length(btrim(p_agency)) not between 2 and 120 then raise exception 'Say who published the document'; end if;
  if char_length(coalesce(p_category, '')) > 120 then raise exception 'The category is too long'; end if;
  if p_url is null or char_length(btrim(p_url)) > 1000 or btrim(p_url) !~ '^https?://[^[:space:]]+$' then
    raise exception 'Give the full web address of the document, starting with https://';
  end if;
  if p_published is not null and p_published > current_date + 1 then raise exception 'The date is in the future'; end if;
  if exists (select 1 from public.observatory_publications where url = btrim(p_url)) then
    raise exception 'A document with this web address has already been added';
  end if;
  v_status := case when v_role = 'admin' then 'approved' else 'pending' end;
  insert into public.observatory_publications(title, title_en, agency, category, published, url, status, submitted_by, submitted_email,
    reviewed_by, reviewed_at)
  values (btrim(p_title), nullif(btrim(coalesce(p_title_en, '')), ''), btrim(p_agency), nullif(btrim(coalesce(p_category, '')), ''),
    p_published, btrim(p_url), v_status, auth.uid(), auth.jwt() ->> 'email',
    case when v_role = 'admin' then auth.jwt() ->> 'email' end, case when v_role = 'admin' then now() end)
  returning id into v_id;
  perform public.observatory_log('publication_added', jsonb_build_object('id', v_id, 'title', btrim(p_title), 'status', v_status));
  return jsonb_build_object('ok', true, 'id', v_id, 'status', v_status);
end $$;

create or replace function public.observatory_review_publication(p_id bigint, p_status text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_title text;
begin
  if not public.is_admin() then raise exception 'Administrator permission required'; end if;
  if p_status is null or p_status not in ('pending','approved','rejected') then raise exception 'Choose approve or reject'; end if;
  update public.observatory_publications set status = p_status, note = nullif(left(btrim(coalesce(p_note, '')), 500), ''),
    reviewed_by = auth.jwt() ->> 'email', reviewed_at = now() where id = p_id returning title into v_title;
  if v_title is null then raise exception 'This document is not on the list'; end if;
  perform public.observatory_log('publication_' || p_status, jsonb_build_object('id', p_id, 'title', v_title));
  return jsonb_build_object('ok', true);
end $$;

-- ------------------------------------------------------------------ site notice, and what every visitor may read
create or replace function public.observatory_set_notice(p_text text, p_kind text default 'info', p_until timestamptz default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_text text := btrim(coalesce(p_text, ''));
begin
  if not public.is_admin() then raise exception 'Administrator permission required'; end if;
  if char_length(v_text) > 300 then raise exception 'Keep the notice under 300 characters'; end if;
  if p_kind is null or p_kind not in ('info','warning') then raise exception 'Choose the kind of notice'; end if;
  insert into public.observatory_settings(key, value, updated_at, updated_by)
  values ('notice', jsonb_build_object('text', v_text, 'kind', p_kind, 'until', p_until, 'set_at', now()), now(), auth.jwt() ->> 'email')
  on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by;
  perform public.observatory_log(case when v_text = '' then 'notice_removed' else 'notice_set' end, jsonb_build_object('text', v_text, 'kind', p_kind, 'until', p_until));
  return jsonb_build_object('ok', true);
end $$;

-- The notice in force and the names contributors agreed to show. Nothing else is public.
create or replace function public.observatory_public() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'notice', (select case when coalesce(s.value ->> 'text', '') <> ''
                             and (s.value ->> 'until' is null or (s.value ->> 'until')::timestamptz > now())
                           then jsonb_build_object('text', s.value ->> 'text', 'kind', s.value ->> 'kind') end
                 from public.observatory_settings s where s.key = 'notice'),
    'contributors', coalesce((select jsonb_agg(m.name order by m.added_at)
                                from public.observatory_members m where m.active and m.credit and m.name is not null), '[]'::jsonb))
$$;

-- ------------------------------------------------------------------ who may call what
revoke all on function public.observatory_log(text, jsonb) from public, anon, authenticated;
revoke all on function public.observatory_role() from public, anon;
revoke all on function public.observatory_request_run(text) from public, anon;
revoke all on function public.observatory_set_schedule(text, text, text, text, integer) from public, anon;
revoke all on function public.observatory_add_contributor(text, text, boolean) from public, anon;
revoke all on function public.observatory_update_contributor(uuid, text, boolean, boolean) from public, anon;
revoke all on function public.observatory_remove_contributor(uuid) from public, anon;
revoke all on function public.observatory_edit_indicator(text, text, text, text, text, text) from public, anon;
revoke all on function public.observatory_admin_indicator(text, boolean, text, text) from public, anon;
revoke all on function public.observatory_submit_publication(text, text, text, text, date, text) from public, anon;
revoke all on function public.observatory_review_publication(bigint, text, text) from public, anon;
revoke all on function public.observatory_set_notice(text, text, timestamptz) from public, anon;
grant execute on function public.observatory_role() to authenticated;
grant execute on function public.observatory_request_run(text) to authenticated;
grant execute on function public.observatory_set_schedule(text, text, text, text, integer) to authenticated;
grant execute on function public.observatory_add_contributor(text, text, boolean) to authenticated;
grant execute on function public.observatory_update_contributor(uuid, text, boolean, boolean) to authenticated;
grant execute on function public.observatory_remove_contributor(uuid) to authenticated;
grant execute on function public.observatory_edit_indicator(text, text, text, text, text, text) to authenticated;
grant execute on function public.observatory_admin_indicator(text, boolean, text, text) to authenticated;
grant execute on function public.observatory_submit_publication(text, text, text, text, date, text) to authenticated;
grant execute on function public.observatory_review_publication(bigint, text, text) to authenticated;
grant execute on function public.observatory_set_notice(text, text, timestamptz) to authenticated;
grant execute on function public.observatory_public() to anon, authenticated;

-- The update scheduler and the publications update use the service role, which is not bound by the rules above.
grant all on public.observatory_jobs, public.observatory_run_requests, public.observatory_members,
  public.observatory_publications, public.observatory_settings, public.observatory_activity to service_role;

notify pgrst, 'reload schema';

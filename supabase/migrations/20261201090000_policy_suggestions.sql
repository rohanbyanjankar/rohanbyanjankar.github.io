-- Suggestions workspace: public intake with administrator-only review.
-- Run this migration in the Supabase SQL Editor before publishing the frontend.

create table if not exists public.policy_suggestions (
  id uuid primary key default gen_random_uuid(),
  reference_code text not null unique default ('SG-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,10))),
  category text not null check (category in ('Policy recommendation','Research proposal','Data request','Platform feedback','Other')),
  title text not null check (char_length(title) between 8 and 180),
  description text not null check (char_length(description) between 30 and 8000),
  expected_impact text check (expected_impact is null or char_length(expected_impact) <= 2500),
  institution text check (institution is null or char_length(institution) <= 180),
  contact_email text check (contact_email is null or (char_length(contact_email) <= 254 and contact_email ~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$')),
  is_anonymous boolean not null default true,
  status text not null default 'Received' check (status in ('Received','Under review','More information requested','Accepted','Not proceeding','Completed')),
  priority text not null default 'Normal' check (priority in ('Low','Normal','High')),
  assigned_to text,
  admin_response text,
  internal_note text,
  submitted_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  reviewed_at timestamptz,
  constraint suggestion_title_trim check (title = btrim(title)),
  constraint suggestion_description_trim check (description = btrim(description))
);

create index if not exists policy_suggestions_submitted_idx on public.policy_suggestions(submitted_at desc);
create index if not exists policy_suggestions_status_idx on public.policy_suggestions(status, submitted_at desc);
alter table public.policy_suggestions enable row level security;

drop policy if exists "Public can submit suggestions" on public.policy_suggestions;
create policy "Public can submit suggestions" on public.policy_suggestions
  for insert to anon, authenticated
  with check (
    status = 'Received' and priority = 'Normal'
    and assigned_to is null and admin_response is null and internal_note is null
    and reviewed_at is null
  );

drop policy if exists "Admins can read suggestions" on public.policy_suggestions;
create policy "Admins can read suggestions" on public.policy_suggestions
  for select to authenticated using (public.is_admin());

drop policy if exists "Admins can update suggestions" on public.policy_suggestions;
create policy "Admins can update suggestions" on public.policy_suggestions
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

revoke all on public.policy_suggestions from public, anon, authenticated;
grant select, update on public.policy_suggestions to authenticated;
revoke insert on public.policy_suggestions from anon, authenticated;

-- Public intake is exposed through a narrowly scoped function, not table-level insert access.
create or replace function public.submit_policy_suggestion(
  p_category text, p_title text, p_description text,
  p_expected_impact text default null, p_institution text default null,
  p_contact_email text default null, p_is_anonymous boolean default true
) returns text
language plpgsql security definer set search_path = public as $
declare v_reference text;
begin
  if p_category not in ('Policy recommendation','Research proposal','Data request','Platform feedback','Other') then raise exception 'Select a valid category'; end if;
  if p_title is null or char_length(btrim(p_title)) not between 8 and 180 then raise exception 'Title must contain 8 to 180 characters'; end if;
  if p_description is null or char_length(btrim(p_description)) not between 30 and 8000 then raise exception 'Details must contain 30 to 8000 characters'; end if;
  if p_expected_impact is not null and char_length(p_expected_impact)>2500 then raise exception 'Expected impact is too long'; end if;
  if p_institution is not null and char_length(p_institution)>180 then raise exception 'Institution name is too long'; end if;
  if p_contact_email is not null and (char_length(p_contact_email)>254 or p_contact_email !~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}

create or replace function public.set_policy_suggestion_updated_at()
returns trigger language plpgsql set search_path = public as $$
begin
  new.updated_at = now();
  if new.status is distinct from old.status and new.status <> 'Received' then
    new.reviewed_at = coalesce(new.reviewed_at, now());
  end if;
  return new;
end;
$$;
drop trigger if exists policy_suggestions_updated_at on public.policy_suggestions;
create trigger policy_suggestions_updated_at before update on public.policy_suggestions
for each row execute function public.set_policy_suggestion_updated_at();
) then raise exception 'Enter a valid email address'; end if;
  insert into public.policy_suggestions(category,title,description,expected_impact,institution,contact_email,is_anonymous)
  values(p_category,btrim(p_title),btrim(p_description),nullif(btrim(p_expected_impact),''),nullif(btrim(p_institution),''),case when p_is_anonymous then null else nullif(btrim(p_contact_email),'') end,coalesce(p_is_anonymous,true))
  returning reference_code into v_reference;
  return v_reference;
end;
$;
revoke all on function public.submit_policy_suggestion(text,text,text,text,text,text,boolean) from public;
grant execute on function public.submit_policy_suggestion(text,text,text,text,text,text,boolean) to anon, authenticated;

create or replace function public.set_policy_suggestion_updated_at()
returns trigger language plpgsql set search_path = public as $$
begin
  new.updated_at = now();
  if new.status is distinct from old.status and new.status <> 'Received' then
    new.reviewed_at = coalesce(new.reviewed_at, now());
  end if;
  return new;
end;
$$;
drop trigger if exists policy_suggestions_updated_at on public.policy_suggestions;
create trigger policy_suggestions_updated_at before update on public.policy_suggestions
for each row execute function public.set_policy_suggestion_updated_at();

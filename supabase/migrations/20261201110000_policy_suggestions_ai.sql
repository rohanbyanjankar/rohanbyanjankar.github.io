-- AI assistance for policy suggestions: embeddings and private similarity matching.
create extension if not exists vector with schema extensions;
alter table public.policy_suggestions
  add column if not exists original_idea text,
  add column if not exists ai_assisted boolean not null default false,
  add column if not exists embedding extensions.vector(1536);

create index if not exists policy_suggestions_embedding_idx
  on public.policy_suggestions using hnsw (embedding extensions.vector_cosine_ops);

create table if not exists public.policy_suggestions_ai_quota (
  fingerprint text not null,
  quota_day date not null default current_date,
  request_count integer not null default 0,
  primary key (fingerprint, quota_day)
);
alter table public.policy_suggestions_ai_quota enable row level security;
revoke all on public.policy_suggestions_ai_quota from public, anon, authenticated;

create or replace function public.consume_policy_suggestions_ai_quota(p_fingerprint text)
returns boolean
language plpgsql security definer set search_path = public as $$
declare v_count integer;
begin
  if p_fingerprint is null or char_length(p_fingerprint) <> 64 then
    raise exception 'Invalid request fingerprint';
  end if;
  insert into public.policy_suggestions_ai_quota(fingerprint, quota_day, request_count)
  values (p_fingerprint, current_date, 1)
  on conflict (fingerprint, quota_day)
  do update set request_count = public.policy_suggestions_ai_quota.request_count + 1
  returning request_count into v_count;
  return v_count <= 30;
end;
$$;
revoke all on function public.consume_policy_suggestions_ai_quota(text) from public, anon, authenticated;
grant execute on function public.consume_policy_suggestions_ai_quota(text) to service_role;

create or replace function public.find_similar_policy_suggestions(
  p_embedding extensions.vector(1536), p_limit integer default 5
)
returns table(similarity double precision)
language sql stable security definer set search_path = public, extensions as $$
  select (1 - (s.embedding <=> p_embedding))::double precision as similarity
  from public.policy_suggestions s
  where s.embedding is not null
  order by s.embedding <=> p_embedding
  limit greatest(1, least(coalesce(p_limit,5), 10));
$$;
revoke all on function public.find_similar_policy_suggestions(extensions.vector, integer) from public, anon, authenticated;
grant execute on function public.find_similar_policy_suggestions(extensions.vector, integer) to service_role;

-- Replace the intake RPC with a version that can preserve the contributor's original wording.
drop function if exists public.submit_policy_suggestion(text,text,text,text,text,text,boolean);
create function public.submit_policy_suggestion(
  p_category text, p_title text, p_description text,
  p_expected_impact text default null, p_institution text default null,
  p_contact_email text default null, p_is_anonymous boolean default true,
  p_original_idea text default null
) returns text
language plpgsql security definer set search_path = public as $$
declare v_reference text;
begin
  if p_category is null or p_category not in ('Policy recommendation','Research proposal','Data request','Platform feedback','Other') then raise exception 'Select a valid category'; end if;
  if p_title is null or char_length(btrim(p_title)) not between 8 and 180 then raise exception 'Title must contain 8 to 180 characters'; end if;
  if p_description is null or char_length(btrim(p_description)) not between 30 and 8000 then raise exception 'Details must contain 30 to 8000 characters'; end if;
  if p_expected_impact is not null and char_length(p_expected_impact)>2500 then raise exception 'Expected impact is too long'; end if;
  if p_institution is not null and char_length(p_institution)>180 then raise exception 'Institution name is too long'; end if;
  if p_original_idea is not null and char_length(p_original_idea)>8500 then raise exception 'Original idea is too long'; end if;
  if not coalesce(p_is_anonymous,true) and p_contact_email is not null
     and (char_length(p_contact_email)>254 or p_contact_email !~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}$') then raise exception 'Enter a valid email address'; end if;
  insert into public.policy_suggestions(category,title,description,expected_impact,institution,contact_email,is_anonymous,original_idea,ai_assisted)
  values(p_category,btrim(p_title),btrim(p_description),nullif(btrim(p_expected_impact),''),nullif(btrim(p_institution),''),case when coalesce(p_is_anonymous,true) then null else nullif(btrim(p_contact_email),'') end,coalesce(p_is_anonymous,true),nullif(btrim(p_original_idea),''),p_original_idea is not null)
  returning reference_code into v_reference;
  return v_reference;
end;
$$;
revoke all on function public.submit_policy_suggestion(text,text,text,text,text,text,boolean,text) from public;
grant execute on function public.submit_policy_suggestion(text,text,text,text,text,text,boolean,text) to anon, authenticated;

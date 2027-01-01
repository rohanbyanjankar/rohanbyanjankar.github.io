-- The Observatory gained three pages under "Research": Think tanks, Commentary and Microdata.
-- The page-view recorder keeps a fixed list of page names; these three are added to it. Nothing else changes:
-- the function is the one from 20270101190000_site_views.sql with a longer list, and its grants stay as they are.

create or replace function public.site_view(p_visitor text default null, p_visit text default null, p_page text default null,
  p_ref text default null, p_device text default null, p_new boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_headers json;
  v_agent text;
  v_ip text;
  v_country text;
  v_day date := (now() at time zone 'Asia/Kathmandu')::date;
  v_salt text;
  v_src text;
  v_visitor uuid;
  v_visit uuid;
  v_page text;
  v_ref text;
begin
  begin
    v_headers := nullif(current_setting('request.headers', true), '')::json;
  exception when others then
    v_headers := null;
  end;
  if v_headers is null then return; end if;                                   -- not a request from a browser

  v_agent := coalesce(v_headers ->> 'user-agent', '');
  if v_agent !~ '^(Mozilla|Opera)' or v_agent ~* '(bot|crawl|spider|slurp|headless|lighthouse|preview|monitor|python|curl|wget)' then return; end if;

  v_page := case when p_page in ('overview', 'explorer', 'daily', 'publications', 'articles', 'thinktanks', 'commentary', 'microdata',
                                 'releases', 'news', 'real', 'prices', 'monetary', 'financial', 'fiscal', 'external') then p_page else 'other' end;
  if p_visitor ~ v_uuid then v_visitor := p_visitor::uuid; end if;
  if v_visitor is not null and p_visit ~ v_uuid then v_visit := p_visit::uuid; end if;
  v_ref := lower(left(coalesce(p_ref, ''), 80));
  if v_ref !~ '^[a-z0-9][a-z0-9._-]{0,79}$' then v_ref := null; end if;

  v_country := upper(coalesce(v_headers ->> 'cf-ipcountry', ''));
  if v_country !~ '^[A-Z]{2}$' or v_country in ('XX', 'T1') then v_country := null; end if;

  v_ip := nullif(trim(split_part(coalesce(v_headers ->> 'cf-connecting-ip', v_headers ->> 'x-real-ip', v_headers ->> 'x-forwarded-for', ''), ',', 1)), '');
  if v_ip is not null then
    insert into public.site_view_salt(day, salt) values (v_day, gen_random_uuid()::text || gen_random_uuid()::text) on conflict (day) do nothing;
    if found then delete from public.site_view_salt where day < v_day; end if;   -- yesterday's secret is thrown away
    select salt into v_salt from public.site_view_salt where day = v_day;
    v_src := left(encode(sha256(convert_to(v_salt || '|' || v_ip, 'UTF8')), 'hex'), 20);
  end if;

  -- Limits, so that nobody can fill the table or inflate the counts by much.
  if (select count(*) from public.site_views where day = v_day) >= 200000 then return; end if;
  if v_src is not null and (select count(*) from public.site_views where day = v_day and src = v_src) >= 3000 then return; end if;
  if v_visitor is not null and (select count(*) from public.site_views where day = v_day and visitor = v_visitor) >= 400 then return; end if;
  if v_src is not null and v_visitor is not null and (select count(distinct visitor) from public.site_views where day = v_day and src = v_src) >= 400
     and not exists (select 1 from public.site_views where day = v_day and visitor = v_visitor) then return; end if;

  insert into public.site_views(day, visitor, visit, page, referrer, device, country, is_new, src)
  values (v_day, v_visitor, v_visit, v_page, v_ref,
          case when p_device in ('phone', 'tablet', 'computer') then p_device end, v_country,
          coalesce(p_new, false) and v_visitor is not null, v_src);
exception when others then
  return;
end;
$$;

-- Visitor counts for the Nepal Economic Observatory.
--
-- The page tells the database which page was opened (public.site_view). Only an administrator can read the
-- counts (public.observatory_visit_stats), on the "Visitors" tab of the Administrator page.
--
-- What is kept for a page view: the time, the page, a random number the visitor's browser made up (so that one
-- person opening ten pages is one visitor), the site the visit came from, the kind of device and the country.
-- What is not kept: the network (IP) address, the browser's description of itself, a name, an email, or what
-- was searched for. To cap how much one address can add in a day, the address is mixed with a secret that is
-- replaced every day and thrown away; the result cannot be turned back into the address.

create table if not exists public.site_views (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  day date not null,                       -- the calendar day in Nepal
  visitor uuid,                            -- random number kept in the visitor's browser; empty when the browser asks not to be tracked
  visit uuid,                              -- changes after 30 minutes without a page being opened
  page text not null,
  referrer text,                           -- where the visit came from; filled on the first page of a visit only
  device text,
  country text,
  is_new boolean not null default false,   -- the first page this browser ever opened here
  src text                                 -- one-day fingerprint of the address (see above)
);
create index if not exists site_views_day_idx on public.site_views(day);
create index if not exists site_views_day_src_idx on public.site_views(day, src);
create index if not exists site_views_day_visitor_idx on public.site_views(day, visitor);

create table if not exists public.site_view_salt (
  day date primary key,
  salt text not null
);

-- Nobody reads or writes these tables directly: no policies, no grants. Everything goes through the functions below.
alter table public.site_views enable row level security;
alter table public.site_view_salt enable row level security;
revoke all on public.site_views from public, anon, authenticated;
revoke all on public.site_view_salt from public, anon, authenticated;

-- ------------------------------------------------------------------ recording a page view
-- Called by the page for every page opened. It never raises: anything it does not accept is dropped quietly.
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

  v_page := case when p_page in ('overview', 'explorer', 'daily', 'publications', 'articles', 'releases', 'news',
                                 'real', 'prices', 'monetary', 'financial', 'fiscal', 'external') then p_page else 'other' end;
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

-- ------------------------------------------------------------------ reading the counts (administrators only)
-- A browser that sent no random number is counted by its one-day fingerprint instead.
create or replace function public.site_view_totals(p_from date, p_to date) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'visitors', count(distinct coalesce(visitor::text, 'a:' || src || ':' || day)),
    'visits', count(distinct coalesce(visit::text, 'a:' || src || ':' || day)),
    'views', count(*),
    'new_visitors', count(distinct visitor) filter (where is_new))
  from public.site_views where day between p_from and p_to
$$;

create or replace function public.observatory_visit_stats(p_days integer default 30) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_today date := (now() at time zone 'Asia/Kathmandu')::date;
  v_days integer := least(greatest(coalesce(p_days, 30), 1), 400);
  v_from date;
  v_first date;
begin
  if not public.is_admin() then
    raise exception 'Only an administrator can read the visitor statistics' using errcode = '42501';
  end if;
  v_from := v_today - (v_days - 1);
  select min(day) into v_first from public.site_views;
  return jsonb_build_object(
    'today', v_today, 'from', v_from, 'days', v_days, 'first_day', v_first,
    'last_view', (select max(at) from public.site_views),
    'totals', jsonb_build_object(
      'today', public.site_view_totals(v_today, v_today),
      'yesterday', public.site_view_totals(v_today - 1, v_today - 1),
      'week', public.site_view_totals(v_today - 6, v_today),
      'period', public.site_view_totals(v_from, v_today),
      'all', public.site_view_totals(coalesce(v_first, v_today), v_today)),
    'by_day', (select coalesce(jsonb_agg(jsonb_build_array(d.day, coalesce(a.visitors, 0), coalesce(a.visits, 0), coalesce(a.views, 0)) order by d.day), '[]'::jsonb)
                 from (select generate_series(greatest(v_from, coalesce(v_first, v_today)), v_today, interval '1 day')::date as day) d
                 left join (select day, count(distinct coalesce(visitor::text, 'a:' || src || ':' || day)) as visitors,
                                   count(distinct coalesce(visit::text, 'a:' || src || ':' || day)) as visits, count(*) as views
                              from public.site_views where day between v_from and v_today group by day) a using (day)),
    'pages', (select coalesce(jsonb_agg(jsonb_build_array(page, views, visitors) order by views desc, page), '[]'::jsonb)
                from (select page, count(*) as views, count(distinct coalesce(visitor::text, 'a:' || src || ':' || day)) as visitors
                        from public.site_views where day between v_from and v_today group by page) p),
    'sources', (select coalesce(jsonb_agg(jsonb_build_array(referrer, visits) order by visits desc, referrer), '[]'::jsonb)
                  from (select referrer, count(distinct coalesce(visit::text, 'a:' || src || ':' || day)) as visits
                          from public.site_views where day between v_from and v_today and referrer is not null
                         group by referrer order by 2 desc limit 40) s),
    'devices', (select coalesce(jsonb_agg(jsonb_build_array(device, visitors) order by visitors desc), '[]'::jsonb)
                  from (select coalesce(device, 'unknown') as device, count(distinct coalesce(visitor::text, 'a:' || src || ':' || day)) as visitors
                          from public.site_views where day between v_from and v_today group by 1) d),
    'countries', (select coalesce(jsonb_agg(jsonb_build_array(country, visitors) order by visitors desc, country), '[]'::jsonb)
                    from (select coalesce(country, '??') as country, count(distinct coalesce(visitor::text, 'a:' || src || ':' || day)) as visitors
                            from public.site_views where day between v_from and v_today group by 1 order by 2 desc limit 40) c),
    'hours', (select coalesce(jsonb_agg(jsonb_build_array(h, views) order by h), '[]'::jsonb)
                from (select extract(hour from at at time zone 'Asia/Kathmandu')::integer as h, count(*) as views
                        from public.site_views where day between v_from and v_today group by 1) x));
end;
$$;

revoke all on function public.site_view(text, text, text, text, text, boolean) from public;
revoke all on function public.site_view_totals(date, date) from public, anon, authenticated;
revoke all on function public.observatory_visit_stats(integer) from public, anon;
grant execute on function public.site_view(text, text, text, text, text, boolean) to anon, authenticated;
grant execute on function public.observatory_visit_stats(integer) to authenticated;

notify pgrst, 'reload schema';

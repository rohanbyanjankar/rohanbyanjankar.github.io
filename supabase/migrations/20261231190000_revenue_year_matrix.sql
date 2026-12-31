-- Speed: one fiscal year's records, added up by revenue head and fiscal day, in a single answer.
--
-- The daily revenue brief, the five-year comparison and the day window on the Executive overview add up total
-- revenue from the records. Without this function the page reads a year a thousand rows at a time (about 25
-- requests a year, about 170 the first time a browser opens the overview). With it, a year is one request.
--
-- Safe to run more than once. It reads only: it changes no table, no rule and no other function. It runs with the
-- caller's own rights (security invoker), so the existing row-level rules on revenue_daily decide who may see data.
-- The page works without it and uses it automatically once it exists.

create or replace function public.get_revenue_year_matrix(p_fiscal_year text, p_upto date default null)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with cell as (
    select r.revenue_head_id as code, c.fiscal_day as day, sum(r.collection_amount) as amount, count(*) as n
    from public.revenue_daily r
    join public.fiscal_calendar c on c.gregorian_date = r.collection_date
    where c.fiscal_year = p_fiscal_year
      and (p_upto is null or r.collection_date <= p_upto)
    group by r.revenue_head_id, c.fiscal_day
  ),
  head as (
    select code, jsonb_object_agg(day::text, amount) as days, sum(n) as n, max(day) as last_day
    from cell
    group by code
  )
  select jsonb_build_object(
    'ready', true,
    'fiscal_year', p_fiscal_year,
    'rows', coalesce((select sum(n) from head), 0),
    'last_day', coalesce((select max(last_day) from head), 0),
    'heads', coalesce((select jsonb_object_agg(code, days) from head), '{}'::jsonb)
  );
$$;

revoke all on function public.get_revenue_year_matrix(text, date) from public, anon;
grant execute on function public.get_revenue_year_matrix(text, date) to authenticated;

-- To undo: drop function if exists public.get_revenue_year_matrix(text, date);

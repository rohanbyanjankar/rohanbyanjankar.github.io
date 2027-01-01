-- The Financial Comptroller General Office's daily status figures that an administrator has matched against the
-- revenue records, kept so that every signed-in user (including access-code visitors) can see the day-by-day match.
-- Amounts are in rupees. Written only by administrators; read by any signed-in user.
create table if not exists public.fcgo_daily_status (
  status_date date primary key,
  bs_date text,
  tax_before numeric(20,2) not null default 0,
  tax_today numeric(20,2) not null default 0,
  tax_upto numeric(20,2) not null default 0,
  non_before numeric(20,2) not null default 0,
  non_today numeric(20,2) not null default 0,
  non_upto numeric(20,2) not null default 0,
  grants_upto numeric(20,2),
  other_upto numeric(20,2),
  saved_by uuid default auth.uid(),
  saved_at timestamptz not null default now()
);
alter table public.fcgo_daily_status enable row level security;
drop policy if exists "fcgo status read" on public.fcgo_daily_status;
create policy "fcgo status read" on public.fcgo_daily_status for select to authenticated using (true);
drop policy if exists "fcgo status admin write" on public.fcgo_daily_status;
create policy "fcgo status admin write" on public.fcgo_daily_status for all to authenticated using (public.is_admin()) with check (public.is_admin());
revoke all on public.fcgo_daily_status from anon;
grant select, insert, update, delete on public.fcgo_daily_status to authenticated;

-- Revenue data is readable only by people who have been let in.
--
-- Before this script the database let any signed-in session read the revenue tables and run the
-- dashboard functions. Two kinds of session counted as signed in without anyone approving them:
--   * an anonymous session started without entering an access code (the code was checked by the page only);
--   * a password account someone registered for themselves (every new account was given the "viewer" role).
--
-- After it, revenue data can be read by: an administrator or editor; a password account the administrator
-- has set to Viewer; or a code-based session holding a code that is not revoked, expired or used up.
-- Nothing here touches the Observatory's tables or the Suggestions tables.

-- 1. A fourth role, "pending": an account that exists but has not been given access.
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role = any (array['admin'::text, 'editor'::text, 'viewer'::text, 'pending'::text]));

-- 2. New password accounts start as "pending" until the administrator sets a role on the Users page.
--    Code-based (anonymous) sessions keep "viewer"; they need a valid code in any case.
create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
 insert into public.profiles(id,display_name,email,role)
 values(new.id,coalesce(new.raw_user_meta_data->>'full_name',new.email),new.email,
        case when coalesce(new.is_anonymous,false) then 'viewer' else 'pending' end)
 on conflict(id) do nothing;
 return new;
end $function$;

-- 3. The one test every rule and function uses.
create or replace function public.can_view_revenue()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select auth.uid() is not null and (
    exists (select 1 from public.profiles p
            where p.id = auth.uid() and p.role in ('admin', 'editor'))
    or exists (select 1 from public.profiles p join auth.users u on u.id = p.id
               where p.id = auth.uid() and p.role = 'viewer' and not coalesce(u.is_anonymous, false))
    or exists (select 1 from public.viewer_access_grants g
               join public.viewer_access_codes c on c.id = g.code_id
               where g.user_id = auth.uid() and c.revoked_at is null
                 and c.expires_at > now() and c.use_count <= c.max_uses)
  )
$function$;

revoke all on function public.can_view_revenue() from public;
revoke all on function public.can_view_revenue() from anon;
grant execute on function public.can_view_revenue() to authenticated, service_role;

-- 4. Table rules: reading needs the test above (it is evaluated once per query, not once per row).
alter policy "daily read" on public.revenue_daily using ((select public.can_view_revenue()));
alter policy "heads read" on public.revenue_heads using ((select public.can_view_revenue()));
alter policy "annual targets read" on public.annual_targets using ((select public.can_view_revenue()));
alter policy "monthly targets read" on public.monthly_targets using ((select public.can_view_revenue()));
alter policy "classification rules read" on public.revenue_classification_rules using ((select public.can_view_revenue()));
alter policy "fcgo status read" on public.fcgo_daily_status using ((select public.can_view_revenue()));

-- 5. Dashboard functions: they run with the owner's rights, so each carries its own check. Replace
--    "is anyone signed in" with the test above, leaving the rest of each function exactly as it is.
do $do$
declare
  r record;
  v_old constant text := $re$if\s+auth\.uid\(\)\s+is\s+null\s+then\s+raise\s+exception\s+'Authentication required'\s*;\s*end\s+if\s*;$re$;
  v_new constant text := $rep$if not public.can_view_revenue() then raise exception 'You do not have access to the revenue dashboard' using errcode = '42501'; end if;$rep$;
  n integer := 0;
begin
  for r in
    select p.oid, pg_get_functiondef(p.oid) as def
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
    where ns.nspname = 'public' and p.prokind = 'f' and p.prosecdef
      and pg_get_functiondef(p.oid) ~* v_old
      and pg_get_functiondef(p.oid) ~* 'revenue_daily|revenue_heads|monthly_targets|annual_targets'
  loop
    execute regexp_replace(r.def, v_old, v_new, 'i');
    n := n + 1;
  end loop;
  if n = 0 then
    raise exception 'No dashboard function carried the sign-in check; nothing was changed';
  end if;
  raise notice 'Revenue access check placed in % functions', n;
end
$do$;

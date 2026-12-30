-- Nepal Economic Observatory: how long things are marked "New" (an administrator setting).
-- Run once in the Supabase SQL Editor, after 20261230090000_observatory_admin.sql. It is safe to run again.
--
-- Adds one function for the Administrator page's "Display" tab and lets every visitor's page read the two
-- periods: one for publications and data releases, one for journal articles. Until a period is saved the
-- site uses 7 days for both.

create or replace function public.observatory_set_display(p_new_days integer, p_new_days_articles integer) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Administrator permission required'; end if;
  if p_new_days is null or p_new_days not between 1 and 30 then
    raise exception 'Publications and releases can be marked New for 1 to 30 days';
  end if;
  if p_new_days_articles is null or p_new_days_articles not between 1 and 90 then
    raise exception 'Journal articles can be marked New for 1 to 90 days';
  end if;
  insert into public.observatory_settings(key, value, updated_at, updated_by)
  values ('display', jsonb_build_object('new_days', p_new_days, 'new_days_articles', p_new_days_articles), now(), auth.jwt() ->> 'email')
  on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by;
  perform public.observatory_log('display_changed', jsonb_build_object('new_days', p_new_days, 'new_days_articles', p_new_days_articles));
  return jsonb_build_object('ok', true);
end $$;

-- What every visitor may read: the notice in force, the credited names, and the two periods.
create or replace function public.observatory_public() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'notice', (select case when coalesce(s.value ->> 'text', '') <> ''
                             and (s.value ->> 'until' is null or (s.value ->> 'until')::timestamptz > now())
                           then jsonb_build_object('text', s.value ->> 'text', 'kind', s.value ->> 'kind') end
                 from public.observatory_settings s where s.key = 'notice'),
    'contributors', coalesce((select jsonb_agg(m.name order by m.added_at)
                                from public.observatory_members m where m.active and m.credit and m.name is not null), '[]'::jsonb),
    'display', (select jsonb_build_object('new_days', (s.value ->> 'new_days')::integer, 'new_days_articles', (s.value ->> 'new_days_articles')::integer)
                  from public.observatory_settings s where s.key = 'display'))
$$;

revoke all on function public.observatory_set_display(integer, integer) from public, anon;
grant execute on function public.observatory_set_display(integer, integer) to authenticated;
grant execute on function public.observatory_public() to anon, authenticated;

notify pgrst, 'reload schema';

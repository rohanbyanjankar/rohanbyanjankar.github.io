-- Nepal Economic Observatory: let the database wake the update scheduler (optional second step).
--
-- Why: the update scheduler is a GitHub workflow that GitHub is asked to start every ten minutes. GitHub starts
-- timed workflows late when it is busy, sometimes by hours, and sometimes not at all. With this script the
-- database itself asks GitHub to run the scheduler every ten minutes, and at once when an administrator presses
-- "Run now", so updates start on time and "Run now" starts within a minute or two.
--
-- It needs a GitHub access token that may start workflows in this one repository and nothing else:
--   1. GitHub > Settings > Developer settings > Personal access tokens > Fine-grained tokens > Generate new token
--        Repository access:       Only select repositories > rohanbyanjankar/rohanbyanjankar.github.io
--        Repository permissions:  Actions > Read and write          (leave everything else at "No access")
--   2. Store the token in the database's vault. Run this ONE line by itself in the SQL Editor, with the token
--      in place of the dots, and do not keep the line anywhere afterwards:
--        select vault.create_secret('github_pat_.....', 'observatory_github_token', 'Starts the Observatory update scheduler');
--   3. Run the rest of this file. Run 20261230090000_observatory_admin.sql first if you have not yet.
--
-- The token stays in the vault. It is read only by the function below, which no visitor, contributor or
-- administrator account can call directly. To stop: select cron.unschedule('observatory-wake-scheduler');
-- and delete the token at GitHub. To replace the token:
--   select vault.update_secret((select id from vault.secrets where name = 'observatory_github_token'), 'github_pat_.....');

create extension if not exists pg_net;
create extension if not exists pg_cron;

-- Ask GitHub to run the scheduler now. Returns the request's number, or null when no token is stored.
create or replace function public.observatory_wake_scheduler() returns bigint
language plpgsql security definer set search_path = public as $$
declare v_token text; v_request bigint;
begin
  select s.decrypted_secret into v_token from vault.decrypted_secrets s where s.name = 'observatory_github_token' limit 1;
  if v_token is null or btrim(v_token) = '' then return null; end if;
  select net.http_post(
    url := 'https://api.github.com/repos/rohanbyanjankar/rohanbyanjankar.github.io/actions/workflows/update-scheduler.yml/dispatches',
    body := jsonb_build_object('ref', 'main'),
    headers := jsonb_build_object('Authorization', 'Bearer ' || btrim(v_token), 'Accept', 'application/vnd.github+json',
                                  'Content-Type', 'application/json', 'User-Agent', 'nepal-economic-observatory',
                                  'X-GitHub-Api-Version', '2022-11-28'),
    timeout_milliseconds := 8000) into v_request;
  insert into public.observatory_settings(key, value, updated_at, updated_by)
  values ('wake', jsonb_build_object('request', v_request, 'at', now()), now(), 'database')
  on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = 'database';
  return v_request;
end $$;

-- "Run now": wake the scheduler as soon as the request is saved. A failure here never blocks the request.
create or replace function public.observatory_wake_on_request() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    perform public.observatory_wake_scheduler();
  exception when others then
    null;
  end;
  return new;
end $$;

drop trigger if exists observatory_wake_on_request on public.observatory_run_requests;
create trigger observatory_wake_on_request after insert on public.observatory_run_requests
  for each row execute function public.observatory_wake_on_request();

-- What the Administrator page shows: whether a token is stored, whether the ten-minute timer is on, and how
-- GitHub answered the last wake-up (204 means accepted; 401 or 403 means the token is wrong or lacks the permission).
create or replace function public.observatory_wake_status() returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_last jsonb; v_code integer;
begin
  if not public.is_admin() then raise exception 'Administrator permission required'; end if;
  select value into v_last from public.observatory_settings where key = 'wake';
  if v_last is not null and (v_last ->> 'request') is not null then
    begin
      select r.status_code into v_code from net._http_response r where r.id = (v_last ->> 'request')::bigint;
    exception when others then
      v_code := null;
    end;
  end if;
  return jsonb_build_object(
    'token', exists (select 1 from vault.decrypted_secrets s where s.name = 'observatory_github_token' and btrim(coalesce(s.decrypted_secret, '')) <> ''),
    'timer', exists (select 1 from cron.job j where j.jobname = 'observatory-wake-scheduler' and j.active),
    'last_at', v_last ->> 'at',
    'last_answer', v_code);
end $$;

revoke all on function public.observatory_wake_scheduler() from public, anon, authenticated;
revoke all on function public.observatory_wake_on_request() from public, anon, authenticated;
revoke all on function public.observatory_wake_status() from public, anon;
grant execute on function public.observatory_wake_status() to authenticated;

-- Every ten minutes. Scheduling under the same name again replaces the earlier timer.
select cron.schedule('observatory-wake-scheduler', '3-59/10 * * * *', $cron$select public.observatory_wake_scheduler()$cron$);

notify pgrst, 'reload schema';

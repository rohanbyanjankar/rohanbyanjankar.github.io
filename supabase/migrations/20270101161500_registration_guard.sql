-- Nobody can create an account for themselves.
--
-- The sign-in service accepts a registration from anyone who has the project's public address and key.
-- Its own switch that stops this ("Allow new users to sign up") also stops code-based sign-in, because a
-- code session is a new anonymous user. So the rule lives here instead, in the database.
--
-- After this script the only new users the database accepts are:
--   * a code-based (anonymous) session;
--   * an account the project owner creates in Supabase with "Auto Confirm User" ticked;
--   * an account the project owner invites.
-- A registration sent by anyone else is refused when the sign-in service tries to save it.
-- This relies on "Confirm email" staying switched on in Supabase (with it off, the service confirms
-- every registration itself and the database cannot tell the two apart).

-- 1. Judge a new user by how it looks when the sign-in service has finished with it. The service creates
--    the user and then, in the same transaction, confirms it (owner-created) or marks it invited. A
--    self-registration is neither, so it is refused at the end of that transaction.
create or replace function public.refuse_unapproved_account()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  u record;
begin
  select is_anonymous, email_confirmed_at, invited_at into u from auth.users where id = new.id;
  if not found then return null; end if;
  if coalesce(u.is_anonymous, false) then return null; end if;
  if u.email_confirmed_at is not null or u.invited_at is not null then return null; end if;
  raise exception 'Registration is closed. Accounts are created by the administrator.' using errcode = '42501';
end $function$;

drop trigger if exists refuse_unapproved_account on auth.users;
create constraint trigger refuse_unapproved_account
  after insert on auth.users
  deferrable initially deferred
  for each row execute function public.refuse_unapproved_account();

-- 2. A code-based session stays a code-based session. Without this, a session started without a code
--    could attach an email address to itself and become a password account.
create or replace function public.refuse_code_session_conversion()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if not coalesce(new.is_anonymous, false)
     or new.email is not null or nullif(new.email_change, '') is not null
     or new.phone is not null or nullif(new.phone_change, '') is not null
     or nullif(new.encrypted_password, '') is not null then
    raise exception 'A code-based session cannot be turned into an account.' using errcode = '42501';
  end if;
  return new;
end $function$;

drop trigger if exists refuse_code_session_conversion on auth.users;
create trigger refuse_code_session_conversion
  before update on auth.users
  for each row when (old.is_anonymous)
  execute function public.refuse_code_session_conversion();

revoke all on function public.refuse_unapproved_account() from public, anon, authenticated;
revoke all on function public.refuse_code_session_conversion() from public, anon, authenticated;

-- Account recovery for administrators. An administrator makes a set of
-- one-time recovery codes while signed in and keeps them somewhere safe.
-- With one code they can choose a new password from the sign-in screen.
-- Guards and residents do not need this: an administrator resets them.

create table public.recovery_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  code_hash text not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index on public.recovery_codes (user_id);
create table public.recovery_attempts (
  id bigint generated always as identity primary key,
  username text not null,
  ok boolean not null,
  at timestamptz not null default now()
);
create index on public.recovery_attempts (at);
alter table public.recovery_codes enable row level security;
alter table public.recovery_attempts enable row level security;
revoke all on public.recovery_codes, public.recovery_attempts from public, anon, authenticated;

-- How many unused codes the signed-in administrator still has.
create function public.my_recovery_codes() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if app.role() is distinct from 'admin' then raise exception 'Not allowed.'; end if;
  return (select jsonb_build_object('left', count(*) filter (where used_at is null), 'made_at', max(created_at))
          from public.recovery_codes where user_id = auth.uid());
end $$;

-- Makes eight new codes and cancels the old ones. Shown once; only hashes are kept.
create function public.new_recovery_codes() returns text[]
language plpgsql security definer set search_path = '' as $$
declare
  v_alphabet constant text := 'abcdefghjkmnpqrstuvwxyz23456789';
  v_codes text[] := '{}';
  v_code text;
  v_bytes bytea;
begin
  if app.role() is distinct from 'admin' then raise exception 'Not allowed.'; end if;
  delete from public.recovery_codes where user_id = auth.uid();
  for i in 1..8 loop
    v_bytes := extensions.gen_random_bytes(10);
    v_code := '';
    for j in 0..9 loop
      v_code := v_code || substr(v_alphabet, get_byte(v_bytes, j) % 31 + 1, 1);
    end loop;
    insert into public.recovery_codes (user_id, code_hash)
    values (auth.uid(), extensions.crypt(v_code, extensions.gen_salt('bf', 8)));
    v_codes := v_codes || (left(v_code, 5) || '-' || right(v_code, 5));
  end loop;
  perform app.audit('recovery.codes_made', 'user', auth.uid()::text);
  return v_codes;
end $$;

-- Called from the sign-in screen, signed out. The answer never says whether
-- the username exists. Five wrong tries lock a username for an hour.
create function public.recover_account(p_username text, p_code text, p_password text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := lower(btrim(coalesce(p_username, '')));
  v_code text := regexp_replace(lower(coalesce(p_code, '')), '[^a-z0-9]', '', 'g');
  v_user uuid;
  v_id uuid;
begin
  v_name := left(split_part(v_name, '@', 1), 30);
  if (select count(*) from public.recovery_attempts
      where username = v_name and not ok and at > now() - interval '1 hour') >= 5
     or (select count(*) from public.recovery_attempts
         where not ok and at > now() - interval '1 hour') >= 40 then
    return jsonb_build_object('ok', false, 'reason', 'locked');
  end if;
  if length(coalesce(p_password, '')) < 10 or length(p_password) > 72
     or p_password !~ '[a-zA-Z]' or p_password !~ '[0-9]'
     or (v_name <> '' and position(v_name in lower(p_password)) > 0) then
    return jsonb_build_object('ok', false, 'reason', 'weak');
  end if;

  select id into v_user from public.profiles where username = v_name and role = 'admin' and active;
  if v_user is not null and length(v_code) = 10 then
    select id into v_id from public.recovery_codes
    where user_id = v_user and used_at is null and code_hash = extensions.crypt(v_code, code_hash)
    limit 1;
  end if;
  if v_id is null then
    insert into public.recovery_attempts (username, ok) values (v_name, false);
    if v_user is not null then
      insert into public.audit_log (actor, actor_role, action, entity, entity_id)
      values (null, null, 'recovery.failed', 'user', v_user::text);
    end if;
    return jsonb_build_object('ok', false, 'reason', 'wrong');
  end if;

  update public.recovery_codes set used_at = now() where id = v_id;
  insert into public.recovery_attempts (username, ok) values (v_name, true);
  update auth.users set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf', 10)), updated_at = now()
  where id = v_user;
  update public.profiles set must_change_password = false where id = v_user;
  delete from auth.sessions where user_id = v_user;   -- sign out every phone that was signed in
  insert into public.audit_log (actor, actor_role, action, entity, entity_id)
  values (v_user, 'admin', 'recovery.used', 'user', v_user::text);
  return jsonb_build_object('ok', true,
    'left', (select count(*) from public.recovery_codes where user_id = v_user and used_at is null));
end $$;

revoke all on function public.my_recovery_codes(), public.new_recovery_codes(), public.recover_account(text, text, text) from public, anon;
grant execute on function public.my_recovery_codes(), public.new_recovery_codes() to authenticated;
grant execute on function public.recover_account(text, text, text) to anon, authenticated;

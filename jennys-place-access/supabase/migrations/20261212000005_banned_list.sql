-- Banned list: vehicles and people the administrator has barred from the
-- complex. The gate is warned as soon as a matching licence disc or driver's
-- licence is scanned, and the database refuses to let them in.

create table public.banned (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  plate text,
  id_number text,
  reason text not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  constraint banned_has_key check (plate is not null or id_number is not null)
);
create index on public.banned (plate);
create index on public.banned (id_number);
alter table public.banned enable row level security;
revoke all on public.banned from anon, authenticated;
grant select on public.banned to authenticated;
create policy banned_admin_read on public.banned for select to authenticated
  using ((select app.role()) = 'admin');

-- The banned entry matching what the guard captured, if any.
create function app.banned_match(p jsonb) returns public.banned
language sql stable security definer set search_path = '' as $$
  select b.* from public.banned b
  where (b.plate is not null and b.plate = app.plate(p ->> 'plate'))
     or (b.id_number is not null
         and upper(b.id_number) in (upper(app.clean(p ->> 'id_number', 20)), upper(app.clean(p ->> 'licence_number', 20))))
  order by b.created_at limit 1
$$;

-- Called by the gate after each scan, so the guard is warned before the code
-- is even asked for. Every hit is written to the audit log.
create function public.guard_check_banned(p_capture jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.banned;
begin
  if app.role() is null or app.role() not in ('guard', 'admin') then raise exception 'Not allowed.'; end if;
  b := app.banned_match(coalesce(p_capture, '{}'));
  if b.id is null then return jsonb_build_object('banned', false); end if;
  perform app.audit('banned.stopped', 'banned', b.id::text, jsonb_build_object(
    'name', b.name, 'plate', app.plate(p_capture ->> 'plate')));
  return jsonb_build_object('banned', true, 'name', b.name, 'reason', b.reason);
end $$;

-- Every way in runs this check, so a banned vehicle or person cannot be
-- admitted with a code or sent to a tenant for approval.
create or replace function app.check_capture(p jsonb) returns void
language plpgsql stable security definer set search_path = '' as $$
declare b public.banned;
begin
  if coalesce((p ->> 'on_foot')::boolean, false) then return; end if;
  if app.plate(p ->> 'plate') is null then
    raise exception 'Scan the vehicle licence disc first.';
  end if;
  if app.clean(p ->> 'id_number', 20) is null and app.clean(p ->> 'licence_number', 20) is null then
    raise exception 'Scan the driver''s licence first.';
  end if;
  b := app.banned_match(p);
  if b.id is not null then
    raise exception 'BANNED: % (%). Do not let them in.', b.name, b.reason;
  end if;
end $$;

create function public.admin_ban(p_name text, p_plate text, p_id_number text, p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := app.clean(p_name, 80);
  v_reason text := app.clean(p_reason, 200);
  v_plate text := app.plate(p_plate);
  v_idn text := upper(regexp_replace(coalesce(p_id_number, ''), '\s', '', 'g'));
  v_id uuid;
begin
  if app.role() is distinct from 'admin' then raise exception 'Not allowed.'; end if;
  v_idn := nullif(left(v_idn, 20), '');
  if v_name is null then raise exception 'Enter a name or description.'; end if;
  if v_plate is null and v_idn is null then raise exception 'Enter a number plate or an ID number.'; end if;
  if v_reason is null then raise exception 'Write why they are banned.'; end if;
  insert into public.banned (name, plate, id_number, reason, created_by)
  values (v_name, v_plate, v_idn, v_reason, auth.uid()) returning id into v_id;
  perform app.audit('banned.added', 'banned', v_id::text, jsonb_build_object('name', v_name, 'plate', v_plate));
  return v_id;
end $$;

create function public.admin_unban(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_name text;
begin
  if app.role() is distinct from 'admin' then raise exception 'Not allowed.'; end if;
  delete from public.banned where id = p_id returning name into v_name;
  if v_name is not null then
    perform app.audit('banned.removed', 'banned', p_id::text, jsonb_build_object('name', v_name));
  end if;
end $$;

revoke all on function app.banned_match(jsonb), app.check_capture(jsonb) from public, anon, authenticated;
revoke all on function public.guard_check_banned(jsonb), public.admin_ban(text, text, text, text), public.admin_unban(uuid)
from public, anon;
grant execute on function public.guard_check_banned(jsonb), public.admin_ban(text, text, text, text), public.admin_unban(uuid)
to authenticated;

-- Numbers residents can phone: the guards (taken from their accounts) and
-- the maintenance and other contacts the administrator lists.

create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('security', 'maintenance', 'management', 'emergency', 'other')),
  name text not null check (length(name) between 1 and 80),
  phone text not null check (phone ~ '^\+?[0-9]{6,15}$'),
  note text check (length(note) <= 120),
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now()
);
alter table public.contacts enable row level security;
revoke all on public.contacts from anon, authenticated;
-- read only through complex_contacts(), so signed-out people see nothing

create function public.complex_contacts() returns table (id text, kind text, name text, phone text, note text, listed boolean)
language sql stable security definer set search_path = '' as $$
  select x.id, x.kind, x.name, x.phone, x.note, x.listed from (
    -- guards who are working here now and have a number on their account
    select 'guard-' || p.id::text as id, 'security' as kind, p.full_name as name, p.phone, 'Guard'::text as note, false as listed, 0 as ord
    from public.profiles p
    where p.role = 'guard' and p.active and coalesce(p.phone, '') <> '' and app.role() is not null
    union all
    select c.id::text, c.kind, c.name, c.phone, c.note, true,
           case c.kind when 'security' then 1 when 'maintenance' then 2 when 'management' then 3 when 'emergency' then 4 else 5 end
    from public.contacts c
    where app.role() is not null
  ) x
  order by x.ord, x.name
$$;

create function public.admin_add_contact(p_kind text, p_name text, p_phone text, p_note text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := app.clean(p_name, 80);
  v_phone text := regexp_replace(coalesce(p_phone, ''), '[^0-9+]', '', 'g');
  v_id uuid;
begin
  if app.role() is distinct from 'admin' then raise exception 'Not allowed.'; end if;
  if p_kind not in ('security', 'maintenance', 'management', 'emergency', 'other') then raise exception 'Choose what the contact is for.'; end if;
  if v_name is null then raise exception 'Enter a name.'; end if;
  if v_phone !~ '^\+?[0-9]{6,15}$' then raise exception 'Enter a phone number, digits only.'; end if;
  if (select count(*) from public.contacts) >= 50 then raise exception 'The list is full. Remove a contact first.'; end if;
  insert into public.contacts (kind, name, phone, note, created_by)
  values (p_kind, v_name, v_phone, app.clean(p_note, 120), auth.uid()) returning id into v_id;
  perform app.audit('contact.added', 'contact', v_id::text, jsonb_build_object('name', v_name, 'kind', p_kind));
  return v_id;
end $$;

create function public.admin_remove_contact(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_name text;
begin
  if app.role() is distinct from 'admin' then raise exception 'Not allowed.'; end if;
  delete from public.contacts where id = p_id returning name into v_name;
  if v_name is not null then
    perform app.audit('contact.removed', 'contact', p_id::text, jsonb_build_object('name', v_name));
  end if;
end $$;

revoke all on function public.complex_contacts(), public.admin_add_contact(text, text, text, text), public.admin_remove_contact(uuid)
from public, anon;
grant execute on function public.complex_contacts(), public.admin_add_contact(text, text, text, text), public.admin_remove_contact(uuid)
to authenticated;

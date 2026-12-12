-- Jenny's Place access control: tables, row-level security, audit trail.
-- Rule of thumb: clients may only READ tables (through RLS). Every change to
-- passes, visits, identity data and incidents goes through a checked function
-- in 20261212000002_functions.sql.

create extension if not exists pgcrypto with schema extensions;

create schema if not exists app;

create type public.user_role as enum ('admin', 'guard', 'tenant');
create type public.visit_status as enum ('pending', 'approved', 'denied', 'on_site', 'exited', 'cancelled');
create type public.pass_status as enum ('active', 'used', 'cancelled');
create type public.approval_method as enum ('code', 'tenant_app', 'phone', 'admin');

-- ---------------------------------------------------------------- tables

create table public.units (
  id uuid primary key default gen_random_uuid(),
  label text not null unique check (length(label) between 1 and 20),
  notes text check (length(notes) <= 300),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique,
  full_name text not null,
  phone text,
  role public.user_role not null,
  unit_id uuid references public.units (id) on delete restrict,
  active boolean not null default true,
  must_change_password boolean not null default true,
  created_at timestamptz not null default now(),
  constraint tenant_has_unit check (role <> 'tenant' or unit_id is not null)
);
create index on public.profiles (unit_id);

create table public.vehicles (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references public.units (id) on delete cascade,
  plate text not null check (plate ~ '^[A-Z0-9]{2,12}$'),
  description text check (length(description) <= 80),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (unit_id, plate)
);
create index on public.vehicles (plate);

create table public.passes (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references public.units (id) on delete cascade,
  created_by uuid references public.profiles (id) on delete set null,
  visitor_name text not null,
  visitor_phone text,
  vehicle_plate text,
  code text not null check (code ~ '^[0-9]{6}$'),
  valid_from date not null,
  valid_until date not null,
  status public.pass_status not null default 'active',
  used_at timestamptz,
  created_at timestamptz not null default now(),
  constraint pass_window check (valid_until >= valid_from and valid_until <= valid_from + 7)
);
create unique index passes_active_code on public.passes (code) where status = 'active';
create index on public.passes (unit_id, created_at desc);

create table public.visits (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references public.units (id) on delete restrict,
  pass_id uuid references public.passes (id) on delete set null,
  visitor_name text not null,
  visitor_phone text,
  vehicle_plate text,
  purpose text,
  status public.visit_status not null,
  approval public.approval_method,
  decided_by uuid,
  decided_at timestamptz,
  decision_note text,
  guard_id uuid,
  entry_at timestamptz,
  exit_at timestamptz,
  exit_guard_id uuid,
  created_at timestamptz not null default now()
);
create index on public.visits (unit_id, created_at desc);
create index on public.visits (status);
create index on public.visits (created_at desc);

-- ID numbers, licence numbers and photo locations live apart from the visit
-- log so tenants and guards can never read them back.
create table public.visit_identity (
  visit_id uuid primary key references public.visits (id) on delete cascade,
  id_number text,
  licence_number text,
  licence_photo_path text,
  visitor_photo_path text,
  created_at timestamptz not null default now()
);

create table public.incidents (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('panic', 'incident')),
  note text,
  created_by uuid,
  created_at timestamptz not null default now(),
  ack_by uuid,
  ack_at timestamptz
);
create index on public.incidents (created_at desc);

create table public.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor uuid,
  actor_role public.user_role,
  action text not null,
  entity text,
  entity_id text,
  details jsonb not null default '{}'
);
create index on public.audit_log (at desc);

create table public.settings (
  key text primary key,
  value jsonb not null check (jsonb_typeof(value) = 'number' and (value #>> '{}')::numeric between 1 and 1825)
);
insert into public.settings (key, value) values
  ('identity_retention_days', '30'),
  ('log_retention_days', '365');

create table public.code_attempts (
  id bigint generated always as identity primary key,
  guard_id uuid not null,
  at timestamptz not null default now(),
  ok boolean not null
);
create index on public.code_attempts (guard_id, at desc);

-- ---------------------------------------------------------------- helpers

-- The caller's role. Null (so every policy fails) when the account is
-- deactivated or still has to replace its temporary password.
create function app.role() returns public.user_role
language sql stable security definer set search_path = '' as $$
  select role from public.profiles
  where id = (select auth.uid()) and active and not must_change_password
$$;

create function app.unit() returns uuid
language sql stable security definer set search_path = '' as $$
  select unit_id from public.profiles
  where id = (select auth.uid()) and active and not must_change_password
$$;

create function app.today() returns date
language sql stable set search_path = '' as $$
  select (now() at time zone 'Africa/Johannesburg')::date
$$;

create function app.clean(p text, p_max int) returns text
language sql immutable set search_path = '' as $$
  select nullif(left(btrim(regexp_replace(coalesce(p, ''), '[[:cntrl:]]', ' ', 'g')), p_max), '')
$$;

create function app.plate(p text) returns text
language sql immutable set search_path = '' as $$
  select nullif(left(regexp_replace(upper(coalesce(p, '')), '[^A-Z0-9]', '', 'g'), 12), '')
$$;

create function app.audit(p_action text, p_entity text, p_entity_id text, p_details jsonb default '{}')
returns void language sql security definer set search_path = '' as $$
  insert into public.audit_log (actor, actor_role, action, entity, entity_id, details)
  values ((select auth.uid()),
          (select role from public.profiles where id = (select auth.uid())),
          p_action, p_entity, p_entity_id, coalesce(p_details, '{}'))
$$;

grant usage on schema app to authenticated;
revoke all on all functions in schema app from public, anon;
grant execute on function app.role(), app.unit(), app.today() to authenticated;

-- ---------------------------------------------------------------- guards on auth

-- Nobody can sign themselves up. Accounts are only created by the admin
-- function, which stamps app_metadata.jp_managed (clients cannot set that).
-- Checked when the creating transaction commits, so a self sign-up is rolled
-- back in full.
create function app.block_self_signup() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from auth.users
             where id = new.id and coalesce(raw_app_meta_data ->> 'jp_managed', '') <> 'true') then
    raise exception 'Sign-ups are disabled. Ask the complex administrator for an account.';
  end if;
  return null;
end $$;
create constraint trigger jp_block_self_signup after insert on auth.users
  deferrable initially deferred
  for each row execute function app.block_self_signup();

-- Changing the password is what clears the "temporary password" lock.
create function app.password_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles set must_change_password = false where id = new.id;
  insert into public.audit_log (actor, action, entity, entity_id)
  values (new.id, 'password.changed', 'user', new.id::text);
  return new;
end $$;
create trigger jp_password_changed after update of encrypted_password on auth.users
  for each row when (old.encrypted_password is distinct from new.encrypted_password)
  execute function app.password_changed();

-- The audit trail is append-only, even for the service role.
create function app.audit_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'The audit log cannot be changed or deleted.';
end $$;
create trigger jp_audit_immutable before update or delete on public.audit_log
  for each row execute function app.audit_immutable();
create trigger jp_audit_no_truncate before truncate on public.audit_log
  for each statement execute function app.audit_immutable();

-- Record admin edits to units and settings, and tenant edits to vehicles.
create function app.audit_row() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_row jsonb := to_jsonb(coalesce(new, old));
begin
  perform app.audit(tg_table_name || '.' || lower(tg_op), tg_table_name,
                    coalesce(v_row ->> 'id', v_row ->> 'key'), v_row);
  return coalesce(new, old);
end $$;
create trigger jp_audit_units after insert or update or delete on public.units
  for each row execute function app.audit_row();
create trigger jp_audit_settings after update on public.settings
  for each row execute function app.audit_row();
create trigger jp_audit_vehicles after insert or delete on public.vehicles
  for each row execute function app.audit_row();

create function app.vehicle_defaults() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.plate := app.plate(new.plate);
  new.description := app.clean(new.description, 80);
  new.created_by := (select auth.uid());
  return new;
end $$;
create trigger jp_vehicle_defaults before insert or update on public.vehicles
  for each row execute function app.vehicle_defaults();

-- ---------------------------------------------------------------- privileges + RLS

alter table public.units enable row level security;
alter table public.profiles enable row level security;
alter table public.vehicles enable row level security;
alter table public.passes enable row level security;
alter table public.visits enable row level security;
alter table public.visit_identity enable row level security;
alter table public.incidents enable row level security;
alter table public.audit_log enable row level security;
alter table public.settings enable row level security;
alter table public.code_attempts enable row level security;

revoke all on all tables in schema public from anon, authenticated;
grant select on public.units, public.profiles, public.vehicles, public.passes,
  public.visits, public.incidents, public.audit_log, public.settings to authenticated;
grant insert, update, delete on public.units to authenticated;
grant insert, delete on public.vehicles to authenticated;
grant update (value) on public.settings to authenticated;
-- visit_identity and code_attempts: no direct access for anyone signed in.

create policy units_read on public.units for select to authenticated
  using ((select app.role()) in ('admin', 'guard') or id = (select app.unit()));
create policy units_admin_insert on public.units for insert to authenticated
  with check ((select app.role()) = 'admin');
create policy units_admin_update on public.units for update to authenticated
  using ((select app.role()) = 'admin') with check ((select app.role()) = 'admin');
create policy units_admin_delete on public.units for delete to authenticated
  using ((select app.role()) = 'admin');

-- Everyone can read their own profile (needed before the password change).
-- The guard sees tenants so he can phone them; the admin sees everyone.
create policy profiles_read on public.profiles for select to authenticated
  using (id = (select auth.uid())
         or (select app.role()) = 'admin'
         or ((select app.role()) = 'guard' and role = 'tenant' and active));

create policy vehicles_read on public.vehicles for select to authenticated
  using ((select app.role()) in ('admin', 'guard') or unit_id = (select app.unit()));
create policy vehicles_insert on public.vehicles for insert to authenticated
  with check ((select app.role()) = 'admin'
              or ((select app.role()) = 'tenant' and unit_id = (select app.unit())));
create policy vehicles_delete on public.vehicles for delete to authenticated
  using ((select app.role()) = 'admin'
         or ((select app.role()) = 'tenant' and unit_id = (select app.unit())));

-- Pass codes: the tenant's own unit and the admin only. The guard never
-- lists codes; he can only test one through guard_lookup_pass().
create policy passes_read on public.passes for select to authenticated
  using ((select app.role()) = 'admin'
         or ((select app.role()) = 'tenant' and unit_id = (select app.unit())));

create policy visits_read on public.visits for select to authenticated
  using ((select app.role()) = 'admin'
         or ((select app.role()) = 'tenant' and unit_id = (select app.unit()))
         or ((select app.role()) = 'guard'
             and (status in ('pending', 'approved', 'on_site')
                  or created_at > now() - interval '24 hours')));

create policy incidents_read on public.incidents for select to authenticated
  using ((select app.role()) = 'admin'
         or ((select app.role()) = 'guard' and created_by = (select auth.uid())
             and created_at > now() - interval '24 hours'));

create policy audit_read on public.audit_log for select to authenticated
  using ((select app.role()) = 'admin');

create policy settings_read on public.settings for select to authenticated
  using ((select app.role()) = 'admin');
create policy settings_update on public.settings for update to authenticated
  using ((select app.role()) = 'admin') with check ((select app.role()) = 'admin');

-- ---------------------------------------------------------------- photos

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('visit-photos', 'visit-photos', false, 4194304, array['image/jpeg', 'image/webp', 'image/png'])
on conflict (id) do nothing;

-- Guard uploads, cannot read back or overwrite. Only the admin can view.
create policy jp_photos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'visit-photos' and (select app.role()) in ('guard', 'admin'));
create policy jp_photos_read on storage.objects for select to authenticated
  using (bucket_id = 'visit-photos' and (select app.role()) = 'admin');

-- ---------------------------------------------------------------- live updates

alter publication supabase_realtime add table public.visits, public.incidents, public.passes;

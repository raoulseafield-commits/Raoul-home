-- Gate upgrade:
--  * the guard scans the vehicle licence disc and the driver's licence
--  * one code is used on the way in and again on the way out
--  * tenant codes come in categories (visitor by car, on foot, delivery)
--  * domestic, garden and maintenance workers are registered by the
--    administrator and carry a standing code that works on their set days

-- ---------------------------------------------------------------- tables

alter table public.passes
  add column category text not null default 'visitor' check (category in ('visitor', 'walking', 'delivery')),
  add column service text check (length(service) <= 40);

create table public.workers (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('domestic', 'garden', 'maintenance')),
  full_name text not null,
  phone text,
  id_number text,
  company text,
  unit_id uuid references public.units (id) on delete cascade,
  days smallint[] not null check (cardinality(days) between 1 and 7 and days <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[]),
  code text not null unique check (code ~ '^[0-9]{6}$'),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint domestic_has_unit check (kind <> 'domestic' or unit_id is not null)
);
create index on public.workers (unit_id);

alter table public.visits
  alter column unit_id drop not null,
  add column category text,
  add column service text,
  add column worker_id uuid references public.workers (id) on delete set null,
  add column on_foot boolean not null default false,
  add column vehicle_desc text,
  add column disc_scanned boolean not null default false,
  add column licence_scanned boolean not null default false,
  add column exit_note text;
create index on public.visits (pass_id) where status = 'on_site';
create index on public.visits (worker_id) where status = 'on_site';

alter table public.visit_identity add column scanned_name text;

-- Worker records hold ID numbers and standing codes: administrator only.
alter table public.workers enable row level security;
revoke all on public.workers from anon, authenticated;
grant select on public.workers to authenticated;
create policy workers_admin_read on public.workers for select to authenticated
  using ((select app.role()) = 'admin');

-- ---------------------------------------------------------------- codes

drop function public.guard_lookup_pass(text);
drop function public.guard_admit_with_pass(text, text, text, text, text, text);
drop function public.guard_request_entry(uuid, text, text, text, text, text, text);
drop function public.create_pass(text, text, text, date, date);
drop function public.guard_exit(uuid);
drop function public.guard_expected();
drop function app.find_pass(text);

-- A code nobody else holds: not an open tenant code, not a worker's code and
-- not the code of someone who is still inside.
create function app.new_code() returns text
language plpgsql security definer set search_path = '' as $$
declare v_code text;
begin
  for i in 1..50 loop
    v_code := lpad((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint % 1000000)::text, 6, '0');
    if not exists (select 1 from public.passes where code = v_code and status = 'active')
       and not exists (select 1 from public.workers where code = v_code)
       and not exists (select 1 from public.passes p join public.visits v on v.pass_id = p.id
                       where p.code = v_code and v.status = 'on_site') then
      return v_code;
    end if;
  end loop;
  raise exception 'Could not create a code. Try again.';
end $$;

create function public.create_pass(
  p_category text, p_service text, p_visitor_name text, p_visitor_phone text,
  p_vehicle_plate text, p_valid_from date, p_valid_until date
) returns public.passes
language plpgsql security definer set search_path = '' as $$
declare
  v_unit uuid := app.unit();
  v_service text := app.clean(p_service, 40);
  v_name text := app.clean(p_visitor_name, 80);
  v_from date := coalesce(p_valid_from, app.today());
  v_until date := coalesce(p_valid_until, v_from);
  v_pass public.passes;
begin
  if app.role() is distinct from 'tenant' then
    raise exception 'Only tenants can create visitor codes.';
  end if;
  if p_category is null or p_category not in ('visitor', 'walking', 'delivery') then
    raise exception 'Choose what the code is for.';
  end if;
  if p_category = 'delivery' then
    if v_service is null then raise exception 'Choose the delivery service.'; end if;
    v_name := coalesce(v_name, v_service || ' driver');
  else
    v_service := null;
  end if;
  if v_name is null then raise exception 'Enter the visitor''s name.'; end if;
  if v_from < app.today() then raise exception 'The start date is in the past.'; end if;
  if v_until < v_from or v_until > v_from + 7 then
    raise exception 'A code can be valid for at most 7 days.';
  end if;
  if v_from > app.today() + 60 then raise exception 'That date is too far ahead.'; end if;
  if (select count(*) from public.passes
      where unit_id = v_unit and status = 'active' and valid_until >= app.today()) >= 20 then
    raise exception 'This unit already has 20 open codes. Cancel one first.';
  end if;

  for i in 1..5 loop
    begin
      insert into public.passes (unit_id, created_by, category, service, visitor_name, visitor_phone,
                                 vehicle_plate, code, valid_from, valid_until)
      values (v_unit, auth.uid(), p_category, v_service, v_name, app.clean(p_visitor_phone, 20),
              case when p_category = 'walking' then null else app.plate(p_vehicle_plate) end,
              app.new_code(), v_from, v_until)
      returning * into v_pass;
      perform app.audit('pass.created', 'pass', v_pass.id::text, jsonb_build_object(
        'visitor', v_name, 'category', p_category, 'from', v_from, 'until', v_until));
      return v_pass;
    exception when unique_violation then
      null; -- two codes drawn at the same moment, draw another
    end;
  end loop;
  raise exception 'Could not create a code. Try again.';
end $$;

-- What a code means right now. Eight wrong codes in ten minutes locks code
-- entry for that account until the window passes, so codes cannot be guessed.
create function app.find_code(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_code text := regexp_replace(coalesce(p_code, ''), '[^0-9]', '', 'g');
  v_fails int;
  v_pass public.passes;
  v_worker public.workers;
  v_visit public.visits;
  v_unit text;
begin
  if app.role() is null or app.role() not in ('guard', 'admin') then
    raise exception 'Only the gate can check codes.';
  end if;
  select count(*) into v_fails from public.code_attempts
  where guard_id = auth.uid() and not ok and at > now() - interval '10 minutes';
  if v_fails >= 8 then
    perform app.audit('pass.lookup_locked', 'pass', null);
    return jsonb_build_object('ok', false, 'reason', 'locked');
  end if;

  select * into v_worker from public.workers where code = v_code;

  -- someone who is inside and now leaving
  select v.* into v_visit from public.visits v
  where v.status = 'on_site'
    and (v.worker_id = v_worker.id
         or v.pass_id in (select id from public.passes where code = v_code and status = 'used'))
  order by v.entry_at desc limit 1 for update;
  if v_visit.id is not null then
    insert into public.code_attempts (guard_id, ok) values (auth.uid(), true);
    return jsonb_build_object('ok', true, 'direction', 'out', 'visit_id', v_visit.id,
      'name', v_visit.visitor_name, 'category', v_visit.category, 'vehicle_plate', v_visit.vehicle_plate,
      'unit_label', (select label from public.units where id = v_visit.unit_id),
      'entry_at', v_visit.entry_at);
  end if;

  select * into v_pass from public.passes where code = v_code and status = 'active' for update;
  if v_pass.id is not null then
    if app.today() < v_pass.valid_from then
      return jsonb_build_object('ok', false, 'reason', 'not_yet_valid', 'valid_from', v_pass.valid_from);
    end if;
    if app.today() > v_pass.valid_until then
      return jsonb_build_object('ok', false, 'reason', 'expired', 'valid_until', v_pass.valid_until);
    end if;
    insert into public.code_attempts (guard_id, ok) values (auth.uid(), true);
    return jsonb_build_object('ok', true, 'direction', 'in', 'kind', 'pass',
      'pass_id', v_pass.id, 'unit_id', v_pass.unit_id, 'created_by', v_pass.created_by,
      'category', v_pass.category, 'service', v_pass.service,
      'unit_label', (select label from public.units where id = v_pass.unit_id),
      'name', v_pass.visitor_name, 'visitor_phone', v_pass.visitor_phone,
      'vehicle_plate', v_pass.vehicle_plate,
      'tenant_name', (select full_name from public.profiles where id = v_pass.created_by));
  end if;

  if v_worker.id is not null then
    select label into v_unit from public.units where id = v_worker.unit_id;
    if not v_worker.active then
      return jsonb_build_object('ok', false, 'reason', 'worker_inactive', 'name', v_worker.full_name);
    end if;
    if not (extract(isodow from app.today())::smallint = any (v_worker.days)) then
      perform app.audit('worker.wrong_day', 'worker', v_worker.id::text);
      return jsonb_build_object('ok', false, 'reason', 'not_today', 'name', v_worker.full_name,
                                'days', to_jsonb(v_worker.days));
    end if;
    insert into public.code_attempts (guard_id, ok) values (auth.uid(), true);
    return jsonb_build_object('ok', true, 'direction', 'in', 'kind', 'worker',
      'worker_id', v_worker.id, 'unit_id', v_worker.unit_id, 'category', v_worker.kind,
      'service', v_worker.company, 'unit_label', v_unit, 'name', v_worker.full_name,
      'visitor_phone', v_worker.phone);
  end if;

  insert into public.code_attempts (guard_id, ok) values (auth.uid(), false);
  perform app.audit('pass.lookup_failed', 'pass', null, jsonb_build_object('fails', v_fails + 1));
  return jsonb_build_object('ok', false, 'reason', 'not_found');
end $$;

create function public.guard_lookup_code(p_code text) returns jsonb
language sql security definer set search_path = '' as $$
  select app.find_code(p_code) - 'created_by'
$$;

-- What the guard captured at the boom. Someone in a vehicle must have the
-- licence disc (number plate) and the driver's licence (ID or licence number).
create function app.check_capture(p jsonb) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if coalesce((p ->> 'on_foot')::boolean, false) then return; end if;
  if app.plate(p ->> 'plate') is null then
    raise exception 'Scan the vehicle licence disc first.';
  end if;
  if app.clean(p ->> 'id_number', 20) is null and app.clean(p ->> 'licence_number', 20) is null then
    raise exception 'Scan the driver''s licence first.';
  end if;
end $$;

create function app.save_identity(p_visit uuid, p jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.visit_identity (visit_id, id_number, licence_number, scanned_name)
  values (p_visit, app.clean(p ->> 'id_number', 20), app.clean(p ->> 'licence_number', 20),
          app.clean(p ->> 'scanned_name', 80))
$$;

-- p_capture: on_foot, plate, vehicle_desc, disc_scanned, id_number,
-- licence_number, scanned_name, licence_scanned, phone
create function public.guard_admit_with_code(p_code text, p_capture jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v jsonb := app.find_code(p_code);
  c jsonb := coalesce(p_capture, '{}');
  v_on_foot boolean := coalesce((c ->> 'on_foot')::boolean, false);
  v_visit uuid;
begin
  if not (v ->> 'ok')::boolean then return v - 'created_by'; end if;
  if v ->> 'direction' = 'out' then
    return jsonb_build_object('ok', false, 'reason', 'already_inside', 'name', v ->> 'name');
  end if;
  if v ->> 'category' = 'walking' and not v_on_foot then
    return jsonb_build_object('ok', false, 'reason', 'walking_code');
  end if;
  if v ->> 'category' in ('visitor', 'delivery') and v_on_foot then
    return jsonb_build_object('ok', false, 'reason', 'vehicle_code');
  end if;
  perform app.check_capture(c);

  if v ->> 'kind' = 'pass' then
    update public.passes set status = 'used', used_at = now() where id = (v ->> 'pass_id')::uuid;
  end if;
  insert into public.visits (unit_id, pass_id, worker_id, category, service, visitor_name, visitor_phone,
                             on_foot, vehicle_plate, vehicle_desc, disc_scanned, licence_scanned,
                             status, approval, decided_by, decided_at, guard_id, entry_at)
  values ((v ->> 'unit_id')::uuid, (v ->> 'pass_id')::uuid, (v ->> 'worker_id')::uuid,
          v ->> 'category', v ->> 'service', v ->> 'name',
          coalesce(app.clean(c ->> 'phone', 20), v ->> 'visitor_phone'),
          v_on_foot,
          case when v_on_foot then null else app.plate(c ->> 'plate') end,
          case when v_on_foot then null else app.clean(c ->> 'vehicle_desc', 80) end,
          not v_on_foot and coalesce((c ->> 'disc_scanned')::boolean, false),
          coalesce((c ->> 'licence_scanned')::boolean, false),
          'on_site', 'code', (v ->> 'created_by')::uuid, now(), auth.uid(), now())
  returning id into v_visit;
  perform app.save_identity(v_visit, c);
  perform app.audit('visit.admitted_with_code', 'visit', v_visit::text, jsonb_build_object(
    'name', v ->> 'name', 'category', v ->> 'category', 'unit', v ->> 'unit_label',
    'disc_scanned', coalesce((c ->> 'disc_scanned')::boolean, false),
    'licence_scanned', coalesce((c ->> 'licence_scanned')::boolean, false)));
  return jsonb_build_object('ok', true, 'visit_id', v_visit, 'name', v ->> 'name',
                            'unit_label', v ->> 'unit_label');
end $$;

-- Leaving: the guard asks for the same code again.
create function public.guard_exit_with_code(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb := app.find_code(p_code);
begin
  if not (v ->> 'ok')::boolean then return v - 'created_by'; end if;
  if v ->> 'direction' <> 'out' then
    return jsonb_build_object('ok', false, 'reason', 'not_inside', 'name', v ->> 'name');
  end if;
  update public.visits set status = 'exited', exit_at = now(), exit_guard_id = auth.uid()
  where id = (v ->> 'visit_id')::uuid and status = 'on_site';
  perform app.audit('visit.exited', 'visit', v ->> 'visit_id', jsonb_build_object('by', 'code'));
  return jsonb_build_object('ok', true, 'name', v ->> 'name', 'unit_label', v ->> 'unit_label');
end $$;

-- Leaving without the code (lost it, phone flat). The reason is recorded.
create function public.guard_exit(p_visit_id uuid, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_note text := app.clean(p_note, 200);
begin
  if app.role() is null or app.role() not in ('guard', 'admin') then raise exception 'Not allowed.'; end if;
  if v_note is null then raise exception 'Write why the code was not used.'; end if;
  update public.visits set status = 'exited', exit_at = now(), exit_guard_id = auth.uid(), exit_note = v_note
  where id = p_visit_id and status = 'on_site';
  if not found then raise exception 'This visitor is not on site.'; end if;
  perform app.audit('visit.exited', 'visit', p_visit_id::text, jsonb_build_object('by', 'no_code', 'note', v_note));
end $$;

-- Visitor without a code: same scans, then the tenant is asked.
create function public.guard_request_entry(
  p_unit_id uuid, p_visitor_name text, p_purpose text, p_capture jsonb
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  c jsonb := coalesce(p_capture, '{}');
  v_name text := app.clean(p_visitor_name, 80);
  v_on_foot boolean := coalesce((c ->> 'on_foot')::boolean, false);
  v_visit uuid;
begin
  if app.role() is null or app.role() not in ('guard', 'admin') then
    raise exception 'Only the gate can log visitors.';
  end if;
  if v_name is null then raise exception 'Enter the visitor''s name.'; end if;
  if not exists (select 1 from public.units where id = p_unit_id and active) then
    raise exception 'Choose the unit being visited.';
  end if;
  perform app.check_capture(c);
  insert into public.visits (unit_id, category, visitor_name, visitor_phone, purpose, on_foot,
                             vehicle_plate, vehicle_desc, disc_scanned, licence_scanned, status, guard_id)
  values (p_unit_id, 'no_code', v_name, app.clean(c ->> 'phone', 20), app.clean(p_purpose, 120), v_on_foot,
          case when v_on_foot then null else app.plate(c ->> 'plate') end,
          case when v_on_foot then null else app.clean(c ->> 'vehicle_desc', 80) end,
          not v_on_foot and coalesce((c ->> 'disc_scanned')::boolean, false),
          coalesce((c ->> 'licence_scanned')::boolean, false), 'pending', auth.uid())
  returning id into v_visit;
  perform app.save_identity(v_visit, c);
  perform app.audit('visit.requested', 'visit', v_visit::text, jsonb_build_object('visitor', v_name));
  return v_visit;
end $$;

-- What the gate expects today, without the codes.
create function public.guard_expected() returns table (
  category text, service text, unit_label text, visitor_name text, vehicle_plate text, valid_until date
) language plpgsql stable security definer set search_path = '' as $$
begin
  if app.role() is null or app.role() not in ('guard', 'admin') then raise exception 'Not allowed.'; end if;
  return query
    select p.category, p.service, u.label, p.visitor_name, p.vehicle_plate, p.valid_until
    from public.passes p join public.units u on u.id = p.unit_id
    where p.status = 'active' and app.today() between p.valid_from and p.valid_until
    union all
    select w.kind, w.company, u.label, w.full_name, null::text, null::date
    from public.workers w left join public.units u on u.id = w.unit_id
    where w.active and extract(isodow from app.today())::smallint = any (w.days)
      and not exists (select 1 from public.visits v where v.worker_id = w.id and v.status = 'on_site')
    order by 3 nulls last, 4;
end $$;

-- ---------------------------------------------------------------- workers

create function public.admin_save_worker(
  p_id uuid, p_kind text, p_full_name text, p_phone text, p_id_number text,
  p_company text, p_unit_id uuid, p_days int[], p_active boolean
) returns public.workers
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := app.clean(p_full_name, 80);
  v_days smallint[] := (select array_agg(distinct d order by d)::smallint[] from unnest(p_days) d where d between 1 and 7);
  v_row public.workers;
begin
  if app.role() is distinct from 'admin' then raise exception 'Not allowed.'; end if;
  if p_kind is null or p_kind not in ('domestic', 'garden', 'maintenance') then
    raise exception 'Choose the type of worker.';
  end if;
  if v_name is null then raise exception 'Enter the worker''s name.'; end if;
  if v_days is null then raise exception 'Choose at least one working day.'; end if;
  if p_kind = 'domestic' and p_unit_id is null then
    raise exception 'Choose the unit the domestic worker works for.';
  end if;
  if p_id is null then
    insert into public.workers (kind, full_name, phone, id_number, company, unit_id, days, code, active)
    values (p_kind, v_name, app.clean(p_phone, 20), app.clean(p_id_number, 20), app.clean(p_company, 80),
            p_unit_id, v_days, app.new_code(), coalesce(p_active, true))
    returning * into v_row;
    perform app.audit('worker.created', 'worker', v_row.id::text,
                      jsonb_build_object('name', v_name, 'kind', p_kind, 'days', v_days));
  else
    update public.workers
    set kind = p_kind, full_name = v_name, phone = app.clean(p_phone, 20),
        id_number = app.clean(p_id_number, 20), company = app.clean(p_company, 80),
        unit_id = p_unit_id, days = v_days, active = coalesce(p_active, true)
    where id = p_id returning * into v_row;
    if v_row.id is null then raise exception 'That worker no longer exists.'; end if;
    perform app.audit('worker.updated', 'worker', v_row.id::text,
                      jsonb_build_object('name', v_name, 'days', v_days, 'active', v_row.active));
  end if;
  return v_row;
end $$;

create function public.admin_new_worker_code(p_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_code text;
begin
  if app.role() is distinct from 'admin' then raise exception 'Not allowed.'; end if;
  if exists (select 1 from public.visits where worker_id = p_id and status = 'on_site') then
    raise exception 'This worker is on site. Sign them out before changing the code.';
  end if;
  update public.workers set code = app.new_code() where id = p_id returning code into v_code;
  if v_code is null then raise exception 'That worker no longer exists.'; end if;
  perform app.audit('worker.code_changed', 'worker', p_id::text);
  return v_code;
end $$;

create function public.admin_delete_worker(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_name text;
begin
  if app.role() is distinct from 'admin' then raise exception 'Not allowed.'; end if;
  delete from public.workers where id = p_id returning full_name into v_name;
  if v_name is null then raise exception 'That worker no longer exists.'; end if;
  perform app.audit('worker.deleted', 'worker', p_id::text, jsonb_build_object('name', v_name));
end $$;

-- The tenant sees who is registered to work in their unit, never the code.
create function public.my_unit_workers() returns table (id uuid, full_name text, days smallint[], active boolean)
language sql stable security definer set search_path = '' as $$
  select w.id, w.full_name, w.days, w.active from public.workers w
  where w.kind = 'domestic' and w.unit_id = app.unit() and app.role() = 'tenant'
  order by w.full_name
$$;

-- ---------------------------------------------------------------- who may call what

revoke all on function
  app.new_code(), app.find_code(text), app.check_capture(jsonb), app.save_identity(uuid, jsonb)
from public, anon, authenticated;
revoke all on function
  public.create_pass(text, text, text, text, text, date, date),
  public.guard_lookup_code(text),
  public.guard_admit_with_code(text, jsonb),
  public.guard_exit_with_code(text),
  public.guard_exit(uuid, text),
  public.guard_request_entry(uuid, text, text, jsonb),
  public.guard_expected(),
  public.admin_save_worker(uuid, text, text, text, text, text, uuid, int[], boolean),
  public.admin_new_worker_code(uuid),
  public.admin_delete_worker(uuid),
  public.my_unit_workers()
from public, anon;
grant execute on function
  public.create_pass(text, text, text, text, text, date, date),
  public.guard_lookup_code(text),
  public.guard_admit_with_code(text, jsonb),
  public.guard_exit_with_code(text),
  public.guard_exit(uuid, text),
  public.guard_request_entry(uuid, text, text, jsonb),
  public.guard_expected(),
  public.admin_save_worker(uuid, text, text, text, text, text, uuid, int[], boolean),
  public.admin_new_worker_code(uuid),
  public.admin_delete_worker(uuid),
  public.my_unit_workers()
to authenticated;

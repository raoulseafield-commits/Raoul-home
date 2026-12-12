-- Resident app upgrade:
--  * access codes come as once-off, group (one code for several guests) or
--    regular (a standing code for set weekdays) bookings
--  * a resident can send an SOS that the gate and the administrator see
--  * the administrator can post messages to everyone

-- ---------------------------------------------------------------- tables

alter table public.passes
  add column booking text not null default 'once' check (booking in ('once', 'group', 'regular')),
  add column max_people int not null default 1 check (max_people between 1 and 50),
  add column uses int not null default 0,
  add column days smallint[] check (days is null or (cardinality(days) between 1 and 7
                                                     and days <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[]));

alter table public.passes drop constraint pass_window;
alter table public.passes add constraint pass_window check (
  valid_until >= valid_from
  and valid_until <= valid_from + case when booking = 'regular' then 366 else 7 end
  and (booking = 'regular') = (days is not null));

alter table public.incidents drop constraint incidents_kind_check;
alter table public.incidents
  add constraint incidents_kind_check check (kind in ('panic', 'incident', 'sos')),
  add column unit_id uuid references public.units (id) on delete set null;

-- The gate sees every resident SOS of the last day; a resident sees their own.
drop policy incidents_read on public.incidents;
create policy incidents_read on public.incidents for select to authenticated
  using ((select app.role()) = 'admin'
         or ((select app.role()) = 'guard' and created_at > now() - interval '24 hours'
             and (created_by = (select auth.uid()) or kind = 'sos'))
         or ((select app.role()) = 'tenant' and created_by = (select auth.uid())
             and created_at > now() - interval '24 hours'));

create table public.notices (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text not null,
  created_by uuid,
  created_at timestamptz not null default now()
);
create index on public.notices (created_at desc);
alter table public.notices enable row level security;
revoke all on public.notices from anon, authenticated;
grant select on public.notices to authenticated;
create policy notices_read on public.notices for select to authenticated
  using ((select app.role()) is not null);
alter publication supabase_realtime add table public.notices;

-- ---------------------------------------------------------------- codes

drop function public.create_pass(text, text, text, text, text, date, date);
drop function public.guard_lookup_code(text);
drop function public.guard_admit_with_code(text, jsonb);
drop function public.guard_exit_with_code(text);
drop function public.guard_expected();
drop function app.find_code(text);

create function public.create_pass(
  p_category text, p_service text, p_visitor_name text, p_visitor_phone text,
  p_vehicle_plate text, p_valid_from date, p_valid_until date,
  p_booking text default 'once', p_max_people int default 1, p_days int[] default null
) returns public.passes
language plpgsql security definer set search_path = '' as $$
declare
  v_unit uuid := app.unit();
  v_service text := app.clean(p_service, 40);
  v_name text := app.clean(p_visitor_name, 80);
  v_from date := coalesce(p_valid_from, app.today());
  v_until date := coalesce(p_valid_until, v_from);
  v_booking text := coalesce(p_booking, 'once');
  v_people int := 1;
  v_days smallint[];
  v_pass public.passes;
begin
  if app.role() is distinct from 'tenant' then
    raise exception 'Only tenants can create visitor codes.';
  end if;
  if p_category is null or p_category not in ('visitor', 'walking', 'delivery') then
    raise exception 'Choose what the code is for.';
  end if;
  if v_booking not in ('once', 'group', 'regular') then raise exception 'Choose the type of booking.'; end if;
  if p_category = 'delivery' then
    if v_booking <> 'once' then raise exception 'A delivery code is for one delivery.'; end if;
    if v_service is null then raise exception 'Choose the delivery service.'; end if;
    v_name := coalesce(v_name, v_service || ' driver');
  else
    v_service := null;
  end if;
  if v_name is null then
    raise exception '%', case when v_booking = 'group' then 'Give the group a name, such as Birthday lunch.'
                              else 'Enter the visitor''s name.' end;
  end if;
  if v_from < app.today() then raise exception 'The start date is in the past.'; end if;
  if v_from > app.today() + 60 then raise exception 'That date is too far ahead.'; end if;

  if v_booking = 'regular' then
    v_days := (select array_agg(distinct d order by d)::smallint[] from unnest(p_days) d where d between 1 and 7);
    if v_days is null then raise exception 'Choose the days this visitor comes.'; end if;
    if v_until < v_from or v_until > v_from + 366 then
      raise exception 'A regular code can run for at most one year.';
    end if;
    if (select count(*) from public.passes where unit_id = v_unit and status = 'active'
        and booking = 'regular' and valid_until >= app.today()) >= 10 then
      raise exception 'This unit already has 10 regular visitors. Cancel one first.';
    end if;
  else
    if v_until < v_from or v_until > v_from + 7 then
      raise exception 'A code can be valid for at most 7 days.';
    end if;
    if v_booking = 'group' then
      v_people := coalesce(p_max_people, 0);
      if v_people < 2 or v_people > 50 then raise exception 'A group is between 2 and 50 guests.'; end if;
    end if;
  end if;
  if (select count(*) from public.passes
      where unit_id = v_unit and status = 'active' and valid_until >= app.today()) >= 30 then
    raise exception 'This unit already has 30 open codes. Cancel one first.';
  end if;

  for i in 1..5 loop
    begin
      insert into public.passes (unit_id, created_by, category, service, visitor_name, visitor_phone,
                                 vehicle_plate, code, valid_from, valid_until, booking, max_people, days)
      values (v_unit, auth.uid(), p_category, v_service, v_name, app.clean(p_visitor_phone, 20),
              case when p_category = 'walking' or v_booking = 'group' then null else app.plate(p_vehicle_plate) end,
              app.new_code(), v_from, v_until, v_booking, v_people, v_days)
      returning * into v_pass;
      perform app.audit('pass.created', 'pass', v_pass.id::text, jsonb_build_object(
        'visitor', v_name, 'category', p_category, 'booking', v_booking, 'from', v_from, 'until', v_until));
      return v_pass;
    exception when unique_violation then
      null; -- two codes drawn at the same moment, draw another
    end;
  end loop;
  raise exception 'Could not create a code. Try again.';
end $$;

-- What a code means right now. p_want says which way the person is going,
-- because a group code can let the next guest in while earlier guests leave.
-- Eight wrong codes in ten minutes locks code entry for that account.
create function app.find_code(p_code text, p_want text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_code text := regexp_replace(coalesce(p_code, ''), '[^0-9]', '', 'g');
  v_fails int;
  v_pass public.passes;
  v_worker public.workers;
  v_visit public.visits;
  v_inside jsonb;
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
  select * into v_pass from public.passes where code = v_code and status = 'active' for update;

  -- people who came in on this code and are still inside
  select jsonb_agg(jsonb_build_object('visit_id', v.id, 'name', v.visitor_name, 'vehicle_plate', v.vehicle_plate,
                                      'on_foot', v.on_foot, 'entry_at', v.entry_at) order by v.entry_at desc)
  into v_inside
  from public.visits v
  where v.status = 'on_site'
    and (v.worker_id = v_worker.id or v.pass_id in (select id from public.passes where code = v_code));

  if v_inside is not null
     and not coalesce(p_want = 'in' and v_pass.booking = 'group' and v_pass.uses < v_pass.max_people, false) then
    select * into v_visit from public.visits where id = (v_inside -> 0 ->> 'visit_id')::uuid;
    insert into public.code_attempts (guard_id, ok) values (auth.uid(), true);
    return jsonb_build_object('ok', true, 'direction', 'out', 'visit_id', v_visit.id,
      'name', v_visit.visitor_name, 'category', v_visit.category, 'vehicle_plate', v_visit.vehicle_plate,
      'unit_label', (select label from public.units where id = v_visit.unit_id),
      'entry_at', v_visit.entry_at, 'inside', v_inside);
  end if;

  if v_pass.id is not null then
    if app.today() < v_pass.valid_from then
      return jsonb_build_object('ok', false, 'reason', 'not_yet_valid', 'valid_from', v_pass.valid_from);
    end if;
    if app.today() > v_pass.valid_until then
      return jsonb_build_object('ok', false, 'reason', 'expired', 'valid_until', v_pass.valid_until);
    end if;
    if v_pass.booking = 'regular' and not (extract(isodow from app.today())::smallint = any (v_pass.days)) then
      return jsonb_build_object('ok', false, 'reason', 'not_today', 'name', v_pass.visitor_name,
                                'days', to_jsonb(v_pass.days));
    end if;
    insert into public.code_attempts (guard_id, ok) values (auth.uid(), true);
    return jsonb_build_object('ok', true, 'direction', 'in', 'kind', 'pass',
      'pass_id', v_pass.id, 'unit_id', v_pass.unit_id, 'created_by', v_pass.created_by,
      'category', v_pass.category, 'service', v_pass.service, 'booking', v_pass.booking,
      'max_people', v_pass.max_people, 'uses', v_pass.uses,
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

-- Checked at the boom before letting someone in.
create function public.guard_lookup_code(p_code text) returns jsonb
language sql security definer set search_path = '' as $$
  select app.find_code(p_code, 'in') - 'created_by' - 'inside'
$$;

create function public.guard_admit_with_code(p_code text, p_capture jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v jsonb := app.find_code(p_code, 'in');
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
    -- once-off: spent on entry. group: spent when the last guest is in.
    -- regular: stays open for the next working day.
    update public.passes
    set uses = uses + 1, used_at = now(),
        status = case when booking = 'once' or (booking = 'group' and uses + 1 >= max_people)
                      then 'used'::public.pass_status else status end
    where id = (v ->> 'pass_id')::uuid;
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
    'booking', v ->> 'booking',
    'disc_scanned', coalesce((c ->> 'disc_scanned')::boolean, false),
    'licence_scanned', coalesce((c ->> 'licence_scanned')::boolean, false)));
  return jsonb_build_object('ok', true, 'visit_id', v_visit, 'name', v ->> 'name',
                            'unit_label', v ->> 'unit_label');
end $$;

-- Leaving: the guard asks for the same code again. When several guests of a
-- group are inside, the guard picks which one is leaving.
create function public.guard_exit_with_code(p_code text, p_visit_id uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v jsonb := app.find_code(p_code, 'out');
  v_id uuid;
begin
  if not (v ->> 'ok')::boolean then return v - 'created_by'; end if;
  if v ->> 'direction' <> 'out' then
    return jsonb_build_object('ok', false, 'reason', 'not_inside', 'name', v ->> 'name');
  end if;
  if jsonb_array_length(v -> 'inside') > 1 then
    if p_visit_id is null then
      return jsonb_build_object('ok', false, 'reason', 'choose', 'name', v ->> 'name', 'inside', v -> 'inside');
    end if;
    if not exists (select 1 from jsonb_array_elements(v -> 'inside') e where (e ->> 'visit_id')::uuid = p_visit_id) then
      return jsonb_build_object('ok', false, 'reason', 'not_inside', 'name', v ->> 'name');
    end if;
    v_id := p_visit_id;
  else
    v_id := (v ->> 'visit_id')::uuid;
  end if;
  update public.visits set status = 'exited', exit_at = now(), exit_guard_id = auth.uid()
  where id = v_id and status = 'on_site';
  perform app.audit('visit.exited', 'visit', v_id::text, jsonb_build_object('by', 'code'));
  return jsonb_build_object('ok', true, 'name', v ->> 'name', 'unit_label', v ->> 'unit_label');
end $$;

-- What the gate expects today, without the codes.
create function public.guard_expected() returns table (
  category text, service text, unit_label text, visitor_name text, vehicle_plate text, valid_until date,
  booking text, people_left int
) language plpgsql stable security definer set search_path = '' as $$
begin
  if app.role() is null or app.role() not in ('guard', 'admin') then raise exception 'Not allowed.'; end if;
  return query
    select p.category, p.service, u.label, p.visitor_name, p.vehicle_plate, p.valid_until,
           p.booking, p.max_people - p.uses
    from public.passes p join public.units u on u.id = p.unit_id
    where p.status = 'active' and app.today() between p.valid_from and p.valid_until
      and (p.booking <> 'regular'
           or (extract(isodow from app.today())::smallint = any (p.days)
               and not exists (select 1 from public.visits v where v.pass_id = p.id and v.status = 'on_site')))
    union all
    select w.kind, w.company, u.label, w.full_name, null::text, null::date, 'worker', 1
    from public.workers w left join public.units u on u.id = w.unit_id
    where w.active and extract(isodow from app.today())::smallint = any (w.days)
      and not exists (select 1 from public.visits v where v.worker_id = w.id and v.status = 'on_site')
    order by 3 nulls last, 4;
end $$;

-- ---------------------------------------------------------------- SOS

-- A resident asks for help. The gate and the administrator are alerted.
create function public.tenant_sos(p_note text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if app.role() is distinct from 'tenant' then raise exception 'Not allowed.'; end if;
  if (select count(*) from public.incidents
      where created_by = auth.uid() and kind = 'sos' and created_at > now() - interval '10 minutes') >= 3 then
    raise exception 'Your SOS has already been sent. If nobody answers, phone 10111.';
  end if;
  insert into public.incidents (kind, note, created_by, unit_id)
  values ('sos', app.clean(p_note, 300), auth.uid(), app.unit()) returning id into v_id;
  perform app.audit('incident.sos', 'incident', v_id::text);
  return v_id;
end $$;

-- The administrator marks any alert as seen; the guard answers an SOS.
create or replace function public.ack_incident(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if app.role() is null or app.role() not in ('admin', 'guard') then raise exception 'Not allowed.'; end if;
  if app.role() = 'guard'
     and not exists (select 1 from public.incidents where id = p_id and kind = 'sos') then
    raise exception 'Not allowed.';
  end if;
  update public.incidents set ack_by = auth.uid(), ack_at = now() where id = p_id and ack_at is null;
  if found then perform app.audit('incident.acknowledged', 'incident', p_id::text); end if;
end $$;

-- ---------------------------------------------------------------- messages

create function public.admin_post_notice(p_title text, p_body text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_title text := app.clean(p_title, 80);
  v_body text := nullif(btrim(left(coalesce(p_body, ''), 1500)), '');
  v_id uuid;
begin
  if app.role() is distinct from 'admin' then raise exception 'Not allowed.'; end if;
  if v_title is null then raise exception 'Give the message a heading.'; end if;
  if v_body is null then raise exception 'Write the message.'; end if;
  insert into public.notices (title, body, created_by) values (v_title, v_body, auth.uid()) returning id into v_id;
  perform app.audit('notice.posted', 'notice', v_id::text, jsonb_build_object('title', v_title));
  return v_id;
end $$;

create function public.admin_delete_notice(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if app.role() is distinct from 'admin' then raise exception 'Not allowed.'; end if;
  delete from public.notices where id = p_id;
  if found then perform app.audit('notice.deleted', 'notice', p_id::text); end if;
end $$;

-- ---------------------------------------------------------------- who may call what

revoke all on function app.find_code(text, text) from public, anon, authenticated;
revoke all on function
  public.create_pass(text, text, text, text, text, date, date, text, int, int[]),
  public.guard_lookup_code(text),
  public.guard_admit_with_code(text, jsonb),
  public.guard_exit_with_code(text, uuid),
  public.guard_expected(),
  public.tenant_sos(text),
  public.admin_post_notice(text, text),
  public.admin_delete_notice(uuid)
from public, anon;
grant execute on function
  public.create_pass(text, text, text, text, text, date, date, text, int, int[]),
  public.guard_lookup_code(text),
  public.guard_admit_with_code(text, jsonb),
  public.guard_exit_with_code(text, uuid),
  public.guard_expected(),
  public.tenant_sos(text),
  public.admin_post_notice(text, text),
  public.admin_delete_notice(uuid)
to authenticated;

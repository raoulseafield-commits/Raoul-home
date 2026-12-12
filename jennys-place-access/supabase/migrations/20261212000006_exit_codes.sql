-- Nobody leaves without a code. A visitor who lost theirs asks the resident
-- for a replacement; the guard can no longer sign anyone out on a reason.

-- Replacement exit codes live apart from the visit so the guard, who can read
-- the visitor list, never sees one.
create table public.exit_codes (
  visit_id uuid primary key references public.visits (id) on delete cascade,
  code text not null unique check (code ~ '^[0-9]{6}$'),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now()
);
alter table public.exit_codes enable row level security;
revoke all on public.exit_codes from anon, authenticated;

-- A new code must not clash with a replacement exit code either.
create or replace function app.new_code() returns text
language plpgsql security definer set search_path = '' as $$
declare v_code text;
begin
  for i in 1..50 loop
    v_code := lpad((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint % 1000000)::text, 6, '0');
    if not exists (select 1 from public.passes where code = v_code and status = 'active')
       and not exists (select 1 from public.workers where code = v_code)
       and not exists (select 1 from public.exit_codes where code = v_code)
       and not exists (select 1 from public.passes p join public.visits v on v.pass_id = p.id
                       where p.code = v_code and v.status = 'on_site') then
      return v_code;
    end if;
  end loop;
  raise exception 'Could not create a code. Try again.';
end $$;

-- A replacement exit code signs out the one visitor it was made for.
create or replace function app.find_code(p_code text, p_want text) returns jsonb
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
    and (v.worker_id = v_worker.id or v.pass_id in (select id from public.passes where code = v_code)
         or v.id in (select visit_id from public.exit_codes where code = v_code));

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

-- The resident (for their own unit) or the administrator gives a visitor who
-- is still inside a new code to leave with. Asking again replaces the last one.
create function public.issue_exit_code(p_visit_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v public.visits;
  v_code text;
  v_recent int;
begin
  if app.role() is null or app.role() not in ('tenant', 'admin') then raise exception 'Not allowed.'; end if;
  select * into v from public.visits where id = p_visit_id;
  if v.id is null or (app.role() = 'tenant' and v.unit_id is distinct from app.unit()) then
    raise exception 'This is not your visitor.';
  end if;
  if v.status <> 'on_site' then raise exception 'This visitor is not on site.'; end if;
  select count(*) into v_recent from public.audit_log
  where actor = auth.uid() and action = 'visit.exit_code_issued' and at > now() - interval '10 minutes';
  if v_recent >= 10 then raise exception 'Too many new codes. Wait a few minutes.'; end if;

  delete from public.exit_codes e using public.visits x where x.id = e.visit_id and x.status <> 'on_site';
  delete from public.exit_codes where visit_id = p_visit_id;
  v_code := app.new_code();
  insert into public.exit_codes (visit_id, code, created_by) values (p_visit_id, v_code, auth.uid());
  perform app.audit('visit.exit_code_issued', 'visit', p_visit_id::text, jsonb_build_object('name', v.visitor_name));
  return jsonb_build_object('code', v_code, 'name', v.visitor_name);
end $$;

-- Signing someone out without any code is now for the administrator only.
create or replace function public.guard_exit(p_visit_id uuid, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_note text := app.clean(p_note, 200);
begin
  if app.role() is distinct from 'admin' then
    raise exception 'Only the administrator can sign someone out without a code.';
  end if;
  if v_note is null then raise exception 'Write why the code was not used.'; end if;
  update public.visits set status = 'exited', exit_at = now(), exit_guard_id = auth.uid(), exit_note = v_note
  where id = p_visit_id and status = 'on_site';
  if not found then raise exception 'This visitor is not on site.'; end if;
  perform app.audit('visit.exited', 'visit', p_visit_id::text, jsonb_build_object('by', 'no_code', 'note', v_note));
end $$;

revoke all on function public.issue_exit_code(uuid) from public, anon;
grant execute on function public.issue_exit_code(uuid) to authenticated;

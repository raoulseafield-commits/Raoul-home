-- Every change to gate data goes through one of these functions. Each one
-- checks who is calling, enforces the allowed step, and writes the audit log.

-- ---------------------------------------------------------------- tenant: passes

create function public.create_pass(
  p_visitor_name text, p_visitor_phone text, p_vehicle_plate text,
  p_valid_from date, p_valid_until date
) returns public.passes
language plpgsql security definer set search_path = '' as $$
declare
  v_unit uuid := app.unit();
  v_name text := app.clean(p_visitor_name, 80);
  v_from date := coalesce(p_valid_from, app.today());
  v_until date := coalesce(p_valid_until, v_from);
  v_code text;
  v_pass public.passes;
begin
  if app.role() is distinct from 'tenant' then
    raise exception 'Only tenants can create visitor codes.';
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

  for i in 1..20 loop
    v_code := lpad((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint % 1000000)::text, 6, '0');
    begin
      insert into public.passes (unit_id, created_by, visitor_name, visitor_phone, vehicle_plate,
                                 code, valid_from, valid_until)
      values (v_unit, auth.uid(), v_name, app.clean(p_visitor_phone, 20), app.plate(p_vehicle_plate),
              v_code, v_from, v_until)
      returning * into v_pass;
      perform app.audit('pass.created', 'pass', v_pass.id::text,
                        jsonb_build_object('visitor', v_name, 'from', v_from, 'until', v_until));
      return v_pass;
    exception when unique_violation then
      null; -- that code is in use, draw another
    end;
  end loop;
  raise exception 'Could not create a code. Try again.';
end $$;

create function public.cancel_pass(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.passes set status = 'cancelled'
  where id = p_id and status = 'active'
    and (app.role() = 'admin' or (app.role() = 'tenant' and unit_id = app.unit()));
  if not found then raise exception 'That code cannot be cancelled.'; end if;
  perform app.audit('pass.cancelled', 'pass', p_id::text);
end $$;

-- ---------------------------------------------------------------- gate: codes

-- Shared check. Eight wrong codes in ten minutes locks code entry for that
-- account until the window passes, so codes cannot be guessed.
create function app.find_pass(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_code text := regexp_replace(coalesce(p_code, ''), '[^0-9]', '', 'g');
  v_pass public.passes;
  v_fails int;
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

  select * into v_pass from public.passes where code = v_code and status = 'active' for update;
  if v_pass.id is null then
    insert into public.code_attempts (guard_id, ok) values (auth.uid(), false);
    perform app.audit('pass.lookup_failed', 'pass', null, jsonb_build_object('fails', v_fails + 1));
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if app.today() < v_pass.valid_from then
    return jsonb_build_object('ok', false, 'reason', 'not_yet_valid', 'valid_from', v_pass.valid_from);
  end if;
  if app.today() > v_pass.valid_until then
    return jsonb_build_object('ok', false, 'reason', 'expired', 'valid_until', v_pass.valid_until);
  end if;
  insert into public.code_attempts (guard_id, ok) values (auth.uid(), true);
  return jsonb_build_object('ok', true, 'pass', jsonb_build_object(
    'id', v_pass.id, 'unit_id', v_pass.unit_id,
    'unit_label', (select label from public.units where id = v_pass.unit_id),
    'visitor_name', v_pass.visitor_name, 'visitor_phone', v_pass.visitor_phone,
    'vehicle_plate', v_pass.vehicle_plate, 'valid_until', v_pass.valid_until,
    'created_by', v_pass.created_by,
    'tenant_name', (select full_name from public.profiles where id = v_pass.created_by)));
end $$;

create function public.guard_lookup_pass(p_code text) returns jsonb
language sql security definer set search_path = '' as $$
  select app.find_pass(p_code) - 'created_by'
$$;

create function public.guard_admit_with_pass(
  p_code text, p_visitor_phone text, p_vehicle_plate text,
  p_id_number text, p_licence_number text, p_purpose text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_found jsonb := app.find_pass(p_code);
  v_pass jsonb := v_found -> 'pass';
  v_visit uuid;
begin
  if not (v_found ->> 'ok')::boolean then return v_found; end if;
  update public.passes set status = 'used', used_at = now() where id = (v_pass ->> 'id')::uuid;
  insert into public.visits (unit_id, pass_id, visitor_name, visitor_phone, vehicle_plate, purpose,
                             status, approval, decided_by, decided_at, guard_id, entry_at)
  values ((v_pass ->> 'unit_id')::uuid, (v_pass ->> 'id')::uuid, v_pass ->> 'visitor_name',
          coalesce(app.clean(p_visitor_phone, 20), v_pass ->> 'visitor_phone'),
          coalesce(app.plate(p_vehicle_plate), v_pass ->> 'vehicle_plate'),
          app.clean(p_purpose, 120), 'on_site', 'code',
          (v_pass ->> 'created_by')::uuid, now(), auth.uid(), now())
  returning id into v_visit;
  insert into public.visit_identity (visit_id, id_number, licence_number)
  values (v_visit, app.clean(p_id_number, 20), app.clean(p_licence_number, 20));
  perform app.audit('visit.admitted_with_code', 'visit', v_visit::text,
                    jsonb_build_object('pass', v_pass ->> 'id', 'unit', v_pass ->> 'unit_label'));
  return jsonb_build_object('ok', true, 'visit_id', v_visit);
end $$;

-- ---------------------------------------------------------------- gate: walk-ups

create function public.guard_request_entry(
  p_unit_id uuid, p_visitor_name text, p_visitor_phone text, p_vehicle_plate text,
  p_purpose text, p_id_number text, p_licence_number text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := app.clean(p_visitor_name, 80);
  v_visit uuid;
begin
  if app.role() is null or app.role() not in ('guard', 'admin') then
    raise exception 'Only the gate can log visitors.';
  end if;
  if v_name is null then raise exception 'Enter the visitor''s name.'; end if;
  if not exists (select 1 from public.units where id = p_unit_id and active) then
    raise exception 'Choose the unit being visited.';
  end if;
  insert into public.visits (unit_id, visitor_name, visitor_phone, vehicle_plate, purpose, status, guard_id)
  values (p_unit_id, v_name, app.clean(p_visitor_phone, 20), app.plate(p_vehicle_plate),
          app.clean(p_purpose, 120), 'pending', auth.uid())
  returning id into v_visit;
  insert into public.visit_identity (visit_id, id_number, licence_number)
  values (v_visit, app.clean(p_id_number, 20), app.clean(p_licence_number, 20));
  perform app.audit('visit.requested', 'visit', v_visit::text, jsonb_build_object('visitor', v_name));
  return v_visit;
end $$;

-- Tenant answers from their phone.
create function public.tenant_decide(p_visit_id uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if app.role() is distinct from 'tenant' then
    raise exception 'Only the tenant can answer this request.';
  end if;
  update public.visits
  set status = case when p_approve then 'approved' else 'denied' end::public.visit_status,
      approval = 'tenant_app', decided_by = auth.uid(), decided_at = now()
  where id = p_visit_id and status = 'pending' and unit_id = app.unit();
  if not found then raise exception 'This request has already been answered.'; end if;
  perform app.audit(case when p_approve then 'visit.approved' else 'visit.denied' end,
                    'visit', p_visit_id::text, jsonb_build_object('by', 'tenant_app'));
end $$;

-- Guard phoned the tenant (or the admin overrides). A note saying who gave
-- the answer is compulsory and lands in the audit log.
create function public.gate_decide(p_visit_id uuid, p_approve boolean, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_note text := app.clean(p_note, 200);
  v_role public.user_role := app.role();
begin
  if v_role is null or v_role not in ('guard', 'admin') then
    raise exception 'Not allowed.';
  end if;
  if v_note is null then raise exception 'Write who you spoke to.'; end if;
  update public.visits
  set status = case when p_approve then 'approved' else 'denied' end::public.visit_status,
      approval = case when v_role = 'admin' then 'admin' else 'phone' end::public.approval_method,
      decided_by = auth.uid(), decided_at = now(), decision_note = v_note
  where id = p_visit_id and status = 'pending';
  if not found then raise exception 'This request has already been answered.'; end if;
  perform app.audit(case when p_approve then 'visit.approved' else 'visit.denied' end,
                    'visit', p_visit_id::text, jsonb_build_object('by', v_role, 'note', v_note));
end $$;

create function public.guard_admit(p_visit_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if app.role() is null or app.role() not in ('guard', 'admin') then raise exception 'Not allowed.'; end if;
  update public.visits set status = 'on_site', entry_at = now(), guard_id = auth.uid()
  where id = p_visit_id and status = 'approved' and decided_at > now() - interval '2 hours';
  if not found then raise exception 'This visitor has no current approval.'; end if;
  perform app.audit('visit.entered', 'visit', p_visit_id::text);
end $$;

create function public.guard_exit(p_visit_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if app.role() is null or app.role() not in ('guard', 'admin') then raise exception 'Not allowed.'; end if;
  update public.visits set status = 'exited', exit_at = now(), exit_guard_id = auth.uid()
  where id = p_visit_id and status = 'on_site';
  if not found then raise exception 'This visitor is not on site.'; end if;
  perform app.audit('visit.exited', 'visit', p_visit_id::text);
end $$;

create function public.guard_cancel(p_visit_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if app.role() is null or app.role() not in ('guard', 'admin') then raise exception 'Not allowed.'; end if;
  update public.visits set status = 'cancelled'
  where id = p_visit_id and status in ('pending', 'approved');
  if not found then raise exception 'This request can no longer be cancelled.'; end if;
  perform app.audit('visit.cancelled', 'visit', p_visit_id::text);
end $$;

-- Photo files are uploaded to visit-photos/<visit id>/..., then linked here.
create function public.attach_photos(p_visit_id uuid, p_licence_path text, p_visitor_path text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if app.role() is null or app.role() not in ('guard', 'admin') then raise exception 'Not allowed.'; end if;
  if (p_licence_path is not null and p_licence_path not like p_visit_id::text || '/%')
     or (p_visitor_path is not null and p_visitor_path not like p_visit_id::text || '/%') then
    raise exception 'Photo does not belong to this visit.';
  end if;
  update public.visit_identity
  set licence_photo_path = coalesce(p_licence_path, licence_photo_path),
      visitor_photo_path = coalesce(p_visitor_path, visitor_photo_path)
  where visit_id = p_visit_id
    and exists (select 1 from public.visits v where v.id = p_visit_id
                and v.created_at > now() - interval '1 hour');
  if not found then raise exception 'Photos can only be added while the visitor is at the gate.'; end if;
end $$;

-- What the gate expects today, without the codes.
create function public.guard_expected() returns table (
  unit_label text, visitor_name text, vehicle_plate text, valid_until date
) language plpgsql stable security definer set search_path = '' as $$
begin
  if app.role() is null or app.role() not in ('guard', 'admin') then raise exception 'Not allowed.'; end if;
  return query
    select u.label, p.visitor_name, p.vehicle_plate, p.valid_until
    from public.passes p join public.units u on u.id = p.unit_id
    where p.status = 'active' and app.today() between p.valid_from and p.valid_until
    order by u.label, p.visitor_name;
end $$;

-- ---------------------------------------------------------------- incidents

create function public.raise_incident(p_kind text, p_note text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if app.role() is null or app.role() not in ('guard', 'admin') then raise exception 'Not allowed.'; end if;
  if p_kind not in ('panic', 'incident') then raise exception 'Unknown incident type.'; end if;
  if p_kind = 'incident' and app.clean(p_note, 500) is null then
    raise exception 'Describe what happened.';
  end if;
  insert into public.incidents (kind, note, created_by)
  values (p_kind, app.clean(p_note, 500), auth.uid()) returning id into v_id;
  perform app.audit('incident.' || p_kind, 'incident', v_id::text);
  return v_id;
end $$;

create function public.ack_incident(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if app.role() is distinct from 'admin' then raise exception 'Not allowed.'; end if;
  update public.incidents set ack_by = auth.uid(), ack_at = now() where id = p_id and ack_at is null;
  perform app.audit('incident.acknowledged', 'incident', p_id::text);
end $$;

-- ---------------------------------------------------------------- admin

-- The only way to read an ID number or photo location. Each look is logged.
create function public.admin_get_identity(p_visit_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  if app.role() is distinct from 'admin' then raise exception 'Not allowed.'; end if;
  select to_jsonb(i) into v from public.visit_identity i where visit_id = p_visit_id;
  perform app.audit('identity.viewed', 'visit', p_visit_id::text);
  return v;
end $$;

create function public.admin_create_units(p_from int, p_to int, p_prefix text default '') returns int
language plpgsql security definer set search_path = '' as $$
declare v_count int;
begin
  if app.role() is distinct from 'admin' then raise exception 'Not allowed.'; end if;
  if p_from < 0 or p_to < p_from or p_to - p_from > 499 then
    raise exception 'Give a range of at most 500 units.';
  end if;
  insert into public.units (label)
  select coalesce(app.clean(p_prefix, 8), '') || n from generate_series(p_from, p_to) n
  on conflict (label) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

create function public.update_my_profile(p_full_name text, p_phone text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if app.clean(p_full_name, 80) is null then raise exception 'Enter your name.'; end if;
  update public.profiles set full_name = app.clean(p_full_name, 80), phone = app.clean(p_phone, 20)
  where id = auth.uid();
end $$;

-- Lists what the purge job must delete, then deletes the rows. Photo files
-- are removed by the purge edge function using the returned paths.
create function app.purge_expired() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_ident int := (select (value #>> '{}')::int from public.settings where key = 'identity_retention_days');
  v_log int := (select (value #>> '{}')::int from public.settings where key = 'log_retention_days');
  v_paths text[];
  v_identities int; v_visits int; v_passes int;
begin
  select coalesce(array_agg(p), '{}') into v_paths from (
    select unnest(array[licence_photo_path, visitor_photo_path]) p
    from public.visit_identity where created_at < now() - make_interval(days => v_ident)) s
  where p is not null;
  delete from public.visit_identity where created_at < now() - make_interval(days => v_ident);
  get diagnostics v_identities = row_count;
  delete from public.visits where created_at < now() - make_interval(days => v_log)
    and status not in ('pending', 'approved', 'on_site');
  get diagnostics v_visits = row_count;
  delete from public.passes where valid_until < app.today() - v_log;
  get diagnostics v_passes = row_count;
  delete from public.code_attempts where at < now() - interval '7 days';
  insert into public.audit_log (action, entity, details)
  values ('purge.run', 'system', jsonb_build_object(
    'identities', v_identities, 'visits', v_visits, 'passes', v_passes, 'photos', cardinality(v_paths)));
  return jsonb_build_object('paths', v_paths, 'identities', v_identities, 'visits', v_visits, 'passes', v_passes);
end $$;

create function public.run_purge() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  -- service role only (edge function); never callable by signed-in users
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'Not allowed.'; end if;
  return app.purge_expired();
end $$;

-- ---------------------------------------------------------------- who may call what

revoke all on all functions in schema public from public, anon, authenticated;
revoke all on all functions in schema app from public, anon;
grant execute on function
  public.create_pass(text, text, text, date, date),
  public.cancel_pass(uuid),
  public.guard_lookup_pass(text),
  public.guard_admit_with_pass(text, text, text, text, text, text),
  public.guard_request_entry(uuid, text, text, text, text, text, text),
  public.tenant_decide(uuid, boolean),
  public.gate_decide(uuid, boolean, text),
  public.guard_admit(uuid),
  public.guard_exit(uuid),
  public.guard_cancel(uuid),
  public.attach_photos(uuid, text, text),
  public.guard_expected(),
  public.raise_incident(text, text),
  public.ack_incident(uuid),
  public.admin_get_identity(uuid),
  public.admin_create_units(int, int, text),
  public.update_my_profile(text, text)
to authenticated;
grant execute on function public.run_purge() to service_role;
grant execute on function app.role(), app.unit(), app.today() to authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

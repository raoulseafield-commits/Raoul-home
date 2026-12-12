-- Push notifications to residents' phones, and a call from the gate that a
-- resident answers in the app and settles on a keypad (9 opens, 0 refuses).

-- One row per phone or browser that agreed to notifications. Only the
-- server reads these; nobody signed in can list them.
create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  endpoint text not null unique check (endpoint ~ '^https://' and length(endpoint) < 1000),
  p256dh text not null check (length(p256dh) < 200),
  auth text not null check (length(auth) < 100),
  created_at timestamptz not null default now()
);
create index on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;

create function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if app.role() is null then raise exception 'Not allowed.'; end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = auth.uid(), p256dh = excluded.p256dh, auth = excluded.auth;
  -- a person keeps at most 8 devices
  delete from public.push_subscriptions where user_id = auth.uid() and id not in (
    select id from public.push_subscriptions where user_id = auth.uid() order by created_at desc limit 8);
end $$;

create function public.remove_push_subscription(p_endpoint text) returns void
language sql security definer set search_path = '' as $$
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id = auth.uid()
$$;

-- A call from the gate about a visitor who is waiting without a code.
create table public.gate_calls (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null references public.visits (id) on delete cascade,
  unit_id uuid not null references public.units (id) on delete cascade,
  guard_id uuid not null references public.profiles (id),
  status text not null default 'ringing' check (status in ('ringing', 'answered', 'granted', 'refused', 'missed', 'ended')),
  answered_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  ended_at timestamptz
);
create index on public.gate_calls (unit_id, created_at desc);
create unique index gate_calls_one_live on public.gate_calls (visit_id) where status in ('ringing', 'answered');
alter table public.gate_calls enable row level security;
revoke all on public.gate_calls from anon, authenticated;
grant select on public.gate_calls to authenticated;
create policy gate_calls_read on public.gate_calls for select to authenticated
  using ((select app.role()) in ('admin', 'guard')
         or ((select app.role()) = 'tenant' and unit_id = (select app.unit())));
alter publication supabase_realtime add table public.gate_calls;

create function public.guard_start_call(p_visit_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v public.visits;
  v_id uuid;
begin
  if app.role() is null or app.role() not in ('guard', 'admin') then raise exception 'Only the gate can call.'; end if;
  select * into v from public.visits where id = p_visit_id;
  if v.id is null or v.status <> 'pending' then raise exception 'This visitor is no longer waiting.'; end if;
  -- a call nobody picked up or hung up on does not block the next one
  update public.gate_calls set status = case when status = 'ringing' then 'missed' else 'ended' end, ended_at = now()
  where visit_id = p_visit_id and status in ('ringing', 'answered');
  insert into public.gate_calls (visit_id, unit_id, guard_id) values (p_visit_id, v.unit_id, auth.uid())
  returning id into v_id;
  perform app.audit('call.started', 'visit', p_visit_id::text, jsonb_build_object('visitor', v.visitor_name));
  return v_id;
end $$;

-- The first resident of the unit to answer takes the call.
create function public.tenant_answer_call(p_call_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if app.role() is distinct from 'tenant' then raise exception 'Not allowed.'; end if;
  update public.gate_calls set status = 'answered', answered_by = auth.uid()
  where id = p_call_id and unit_id = app.unit() and status = 'ringing';
  if not found then raise exception 'This call was already answered or has ended.'; end if;
end $$;

-- The keypad: 9 lets the visitor in, 0 refuses. Works whether or not the
-- resident picked up first.
create function public.tenant_call_key(p_call_id uuid, p_key text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  c public.gate_calls;
  v_grant boolean;
begin
  if app.role() is distinct from 'tenant' then raise exception 'Not allowed.'; end if;
  if p_key not in ('9', '0') then return 'ignored'; end if;
  v_grant := p_key = '9';
  select * into c from public.gate_calls where id = p_call_id and unit_id = app.unit() for update;
  if c.id is null or c.status not in ('ringing', 'answered') then raise exception 'This call has ended.'; end if;
  if c.answered_by is not null and c.answered_by <> auth.uid() then raise exception 'Someone else in your unit took this call.'; end if;
  update public.visits
  set status = case when v_grant then 'approved' else 'denied' end::public.visit_status,
      approval = 'tenant_app', decided_by = auth.uid(), decided_at = now(),
      decision_note = 'Answered the call from the gate'
  where id = c.visit_id and status = 'pending';
  if not found then raise exception 'This request has already been answered.'; end if;
  update public.gate_calls set status = case when v_grant then 'granted' else 'refused' end,
         answered_by = auth.uid(), ended_at = now() where id = c.id;
  perform app.audit(case when v_grant then 'visit.approved' else 'visit.denied' end,
                    'visit', c.visit_id::text, jsonb_build_object('by', 'gate_call', 'key', p_key));
  return case when v_grant then 'granted' else 'refused' end;
end $$;

-- Either side hangs up.
create function public.end_gate_call(p_call_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if app.role() is null then raise exception 'Not allowed.'; end if;
  update public.gate_calls
  set status = case when status = 'ringing' and app.role() <> 'tenant' then 'missed' else 'ended' end, ended_at = now()
  where id = p_call_id and status in ('ringing', 'answered')
    and (app.role() in ('guard', 'admin')
         or (unit_id = app.unit() and (answered_by is null or answered_by = auth.uid()) and status = 'answered'));
end $$;

revoke all on function public.save_push_subscription(text, text, text), public.remove_push_subscription(text),
  public.guard_start_call(uuid), public.tenant_answer_call(uuid), public.tenant_call_key(uuid, text),
  public.end_gate_call(uuid) from public, anon;
grant execute on function public.save_push_subscription(text, text, text), public.remove_push_subscription(text),
  public.guard_start_call(uuid), public.tenant_answer_call(uuid), public.tenant_call_key(uuid, text),
  public.end_gate_call(uuid) to authenticated;

-- The key pair that signs notifications. Made by the server the first time it
-- is needed and never leaves it: no one can read this table through the API.
create table public.push_keys (
  id          int primary key check (id = 1),
  public_key  text not null,
  private_jwk jsonb not null,
  created_at  timestamptz not null default now()
);
alter table public.push_keys enable row level security;
revoke all on public.push_keys from public, anon, authenticated;

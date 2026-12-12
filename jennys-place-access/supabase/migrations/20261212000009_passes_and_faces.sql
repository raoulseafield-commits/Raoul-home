-- A scannable pass for each resident and each worker, and a photo of the
-- person so the guard can check the face against whoever is holding it.

-- The secret inside each QR code. Nobody reads these tables directly.
create table public.resident_passes (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  token text not null unique,
  created_at timestamptz not null default now()
);
create table public.worker_passes (
  worker_id uuid primary key references public.workers (id) on delete cascade,
  token text not null unique,
  created_at timestamptz not null default now()
);
alter table public.resident_passes enable row level security;
alter table public.worker_passes enable row level security;
revoke all on public.resident_passes, public.worker_passes from public, anon, authenticated;

create function app.new_token() returns text
language sql volatile set search_path = '' as $$
  select replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')
$$;

-- A resident's own pass. p_renew makes a new one, so a copied pass stops working.
create function public.my_pass(p_renew boolean default false) returns text
language plpgsql security definer set search_path = '' as $$
declare v_token text;
begin
  if app.role() is distinct from 'tenant' then raise exception 'Only residents have a pass.'; end if;
  if p_renew then
    delete from public.resident_passes where user_id = auth.uid();
    perform app.audit('pass.resident_renewed', 'profile', auth.uid()::text);
  end if;
  select token into v_token from public.resident_passes where user_id = auth.uid();
  if v_token is null then
    insert into public.resident_passes (user_id, token) values (auth.uid(), app.new_token())
    on conflict (user_id) do update set user_id = excluded.user_id returning token into v_token;
  end if;
  return 'JPR.' || v_token;
end $$;

-- A worker's card, made by the administrator.
create function public.admin_worker_pass(p_worker_id uuid, p_renew boolean default false) returns text
language plpgsql security definer set search_path = '' as $$
declare v_token text;
begin
  if app.role() is distinct from 'admin' then raise exception 'Not allowed.'; end if;
  if not exists (select 1 from public.workers where id = p_worker_id) then raise exception 'Unknown worker.'; end if;
  if p_renew then
    delete from public.worker_passes where worker_id = p_worker_id;
    perform app.audit('pass.worker_renewed', 'worker', p_worker_id::text);
  end if;
  select token into v_token from public.worker_passes where worker_id = p_worker_id;
  if v_token is null then
    insert into public.worker_passes (worker_id, token) values (p_worker_id, app.new_token())
    on conflict (worker_id) do update set worker_id = excluded.worker_id returning token into v_token;
  end if;
  return 'JPW.' || v_token;
end $$;

-- The guard scans a pass. A resident's pass says who they are; a worker's
-- card stands in for their code, with the same rules about days.
create function public.guard_scan_pass(p_text text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_fails int;
  v_kind text := left(coalesce(p_text, ''), 4);
  v_token text := substr(coalesce(p_text, ''), 5, 80);
  p public.profiles;
  w public.workers;
begin
  if app.role() is null or app.role() not in ('guard', 'admin') then raise exception 'Only the gate can scan passes.'; end if;
  select count(*) into v_fails from public.code_attempts
  where guard_id = auth.uid() and not ok and at > now() - interval '10 minutes';
  if v_fails >= 8 then return jsonb_build_object('ok', false, 'reason', 'locked'); end if;

  if v_kind = 'JPR.' then
    select pr.* into p from public.resident_passes rp join public.profiles pr on pr.id = rp.user_id where rp.token = v_token;
    if p.id is not null then
      insert into public.code_attempts (guard_id, ok) values (auth.uid(), true);
      if not p.active or p.role <> 'tenant' then
        perform app.audit('pass.resident_refused', 'profile', p.id::text, jsonb_build_object('name', p.full_name));
        return jsonb_build_object('ok', false, 'reason', 'inactive', 'name', p.full_name);
      end if;
      perform app.audit('pass.resident_scanned', 'profile', p.id::text, jsonb_build_object('name', p.full_name));
      return jsonb_build_object('ok', true, 'kind', 'resident', 'id', p.id, 'name', p.full_name,
        'unit_label', (select label from public.units where id = p.unit_id), 'photo', 'tenant/' || p.id::text || '.jpg');
    end if;
  elsif v_kind = 'JPW.' then
    select wk.* into w from public.worker_passes wp join public.workers wk on wk.id = wp.worker_id where wp.token = v_token;
    if w.id is not null then
      insert into public.code_attempts (guard_id, ok) values (auth.uid(), true);
      return jsonb_build_object('ok', true, 'kind', 'worker', 'id', w.id, 'name', w.full_name, 'worker_kind', w.kind,
        'code', w.code, 'unit_label', (select label from public.units where id = w.unit_id),
        'photo', 'worker/' || w.id::text || '.jpg');
    end if;
  end if;
  insert into public.code_attempts (guard_id, ok) values (auth.uid(), false);
  return jsonb_build_object('ok', false, 'reason', 'not_found');
end $$;

revoke all on function app.new_token() from public, anon, authenticated;
revoke all on function public.my_pass(boolean), public.admin_worker_pass(uuid, boolean), public.guard_scan_pass(text) from public, anon;
grant execute on function public.my_pass(boolean), public.admin_worker_pass(uuid, boolean), public.guard_scan_pass(text) to authenticated;

-- Photos of residents and workers. The administrator adds them; the gate can look.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('faces', 'faces', false, 2097152, array['image/jpeg'])
on conflict (id) do nothing;
create policy jp_faces_read on storage.objects for select to authenticated
  using (bucket_id = 'faces' and (select app.role()) in ('admin', 'guard'));
create policy jp_faces_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'faces' and (select app.role()) = 'admin');
create policy jp_faces_update on storage.objects for update to authenticated
  using (bucket_id = 'faces' and (select app.role()) = 'admin')
  with check (bucket_id = 'faces' and (select app.role()) = 'admin');
create policy jp_faces_delete on storage.objects for delete to authenticated
  using (bucket_id = 'faces' and (select app.role()) = 'admin');

-- The gate takes three photos of a vehicle arrival: the licence disc, the
-- driver's licence card and the front of the car. visitor_photo_path holds the
-- front of the car; the disc gets its own column.
alter table public.visit_identity add column disc_photo_path text;

drop function public.attach_photos(uuid, text, text);
create function public.attach_photos(p_visit_id uuid, p_licence_path text, p_visitor_path text, p_disc_path text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if app.role() is null or app.role() not in ('guard', 'admin') then raise exception 'Not allowed.'; end if;
  if exists (select 1 from unnest(array[p_licence_path, p_visitor_path, p_disc_path]) p
             where p is not null and p not like p_visit_id::text || '/%') then
    raise exception 'Photo does not belong to this visit.';
  end if;
  update public.visit_identity
  set licence_photo_path = coalesce(p_licence_path, licence_photo_path),
      visitor_photo_path = coalesce(p_visitor_path, visitor_photo_path),
      disc_photo_path = coalesce(p_disc_path, disc_photo_path)
  where visit_id = p_visit_id
    and exists (select 1 from public.visits v where v.id = p_visit_id
                and v.created_at > now() - interval '1 hour');
  if not found then raise exception 'Photos can only be added while the visitor is at the gate.'; end if;
end $$;
revoke all on function public.attach_photos(uuid, text, text, text) from public, anon;
grant execute on function public.attach_photos(uuid, text, text, text) to authenticated;

create or replace function app.purge_expired() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_ident int := (select (value #>> '{}')::int from public.settings where key = 'identity_retention_days');
  v_log int := (select (value #>> '{}')::int from public.settings where key = 'log_retention_days');
  v_paths text[];
  v_identities int; v_visits int; v_passes int;
begin
  select coalesce(array_agg(p), '{}') into v_paths from (
    select unnest(array[licence_photo_path, visitor_photo_path, disc_photo_path]) p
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

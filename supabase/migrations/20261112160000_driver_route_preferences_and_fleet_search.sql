begin;

-- Drivers can tell operations which published routes they prefer. Preferences
-- inform scheduling, while administrators retain final assignment authority.
create table public.driver_transport_route_preferences (
  driver_user_id uuid not null references auth.users (id) on delete cascade,
  route_id uuid not null references public.transport_routes (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (driver_user_id, route_id)
);

alter table public.driver_transport_route_preferences enable row level security;
revoke all on public.driver_transport_route_preferences from public, anon, authenticated;

create function public.set_my_transport_route_preferences(p_route_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_route_ids uuid[] := coalesce(p_route_ids, '{}'::uuid[]);
  v_distinct_count integer;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.' using errcode = '28000';
  end if;
  if not public.current_user_has_role('driver') or not exists (
    select 1 from public.driver_applications da
    join public.profiles p on p.id = da.user_id
    where da.user_id = auth.uid() and da.status = 'approved' and p.account_status = 'active'
  ) then
    raise exception 'Only an active, approved driver can set route preferences.' using errcode = '42501';
  end if;
  if cardinality(v_route_ids) > 20 then
    raise exception 'Choose no more than 20 routes.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('sureseat-driver-route-preferences'), hashtext(auth.uid()::text));

  select count(distinct route_id) into v_distinct_count
  from unnest(v_route_ids) as requested(route_id);
  if v_distinct_count <> cardinality(v_route_ids) then
    raise exception 'Remove duplicate route selections.' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(v_route_ids) as requested(route_id)
    where requested.route_id is null or not exists (
      select 1 from public.transport_routes r
      where r.id = requested.route_id and r.status = 'published'
    )
  ) then
    raise exception 'Every selected route must be published and available.' using errcode = '23514';
  end if;

  delete from public.driver_transport_route_preferences
  where driver_user_id = auth.uid();
  insert into public.driver_transport_route_preferences (driver_user_id, route_id)
  select auth.uid(), requested.route_id
  from unnest(v_route_ids) as requested(route_id);

  perform public.write_audit_log(
    'driver.transport_route_preferences_updated', auth.uid(),
    jsonb_build_object('route_ids', to_jsonb(v_route_ids))
  );
end;
$$;

create function public.list_my_transport_route_preferences()
returns table (route_id uuid, route_name text, via text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.current_user_has_role('driver') then
    raise exception 'An approved Driver account is required.' using errcode = '42501';
  end if;
  return query
  select r.id, r.name, r.via
  from public.driver_transport_route_preferences pref
  join public.transport_routes r on r.id = pref.route_id and r.status = 'published'
  where pref.driver_user_id = auth.uid()
  order by r.name, r.via;
end;
$$;

create function public.list_driver_transport_route_preferences(p_driver_user_id uuid)
returns table (route_id uuid, route_name text, via text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not (
    public.current_user_has_role('administrator')
    or public.current_user_has_role('super_admin')
    or public.current_user_has_permission('drivers.read')
    or public.current_user_has_permission('drivers.approve')
    or public.current_user_has_permission('support.manage')
  ) then
    raise exception 'You are not authorized to view driver route preferences.' using errcode = '42501';
  end if;
  return query
  select r.id, r.name, r.via
  from public.driver_transport_route_preferences pref
  join public.transport_routes r on r.id = pref.route_id
  where pref.driver_user_id = p_driver_user_id
  order by r.name, r.via;
end;
$$;

drop function public.list_transport_departure_assignments();

create function public.list_transport_departure_assignments()
returns table (
  vehicle_id uuid,
  registration_number text,
  seating_capacity integer,
  driver_user_id uuid,
  driver_name text,
  preferred_route_ids uuid[]
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.current_user_has_permission('routes.manage') then
    raise exception 'You do not have permission to schedule departures.' using errcode = '42501';
  end if;

  return query
  select v.id, v.registration_number, v.seating_capacity,
         p.id, coalesce(p.full_name, 'Driver account'),
         coalesce(array_agg(pref.route_id order by pref.route_id)
           filter (where pref.route_id is not null), '{}'::uuid[])
  from public.vehicle_assignments va
  join public.vehicles v on v.id = va.vehicle_id and v.status = 'active'
  join public.profiles p on p.id = va.driver_user_id and p.account_status = 'active'
  join public.user_roles ur on ur.user_id = va.driver_user_id and ur.role = 'driver'
  join public.driver_applications da on da.user_id = va.driver_user_id and da.status = 'approved'
  left join public.driver_transport_route_preferences pref on pref.driver_user_id = va.driver_user_id
  where va.ended_at is null
    and not exists (
      select 1 from unnest(array['registration', 'insurance', 'roadworthiness']::text[]) as required(document_type)
      where not exists (
        select 1 from public.vehicle_documents vd
        where vd.vehicle_id = v.id
          and vd.document_type = required.document_type
          and vd.review_status = 'approved'
          and (vd.document_type = 'registration' or vd.expiry_date >= current_date)
          and not exists (
            select 1 from public.vehicle_documents newer
            where newer.vehicle_id = vd.vehicle_id
              and newer.document_type = vd.document_type
              and newer.uploaded_at > vd.uploaded_at
          )
      )
    )
  group by v.id, v.registration_number, v.seating_capacity, p.id, p.full_name
  order by p.full_name, v.registration_number;
end;
$$;

create function public.list_vehicle_assignment_directory()
returns table (vehicle_id uuid, driver_user_id uuid, driver_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.current_user_has_permission('vehicles.manage') then
    raise exception 'You do not have permission to manage vehicle assignments.' using errcode = '42501';
  end if;
  return query
  select va.vehicle_id, va.driver_user_id, coalesce(p.full_name, 'Driver account')
  from public.vehicle_assignments va
  left join public.profiles p on p.id = va.driver_user_id
  where va.ended_at is null
  order by p.full_name;
end;
$$;

revoke all on function public.set_my_transport_route_preferences(uuid[]) from public, anon;
revoke all on function public.list_my_transport_route_preferences() from public, anon;
revoke all on function public.list_driver_transport_route_preferences(uuid) from public, anon;
revoke all on function public.list_transport_departure_assignments() from public, anon;
revoke all on function public.list_vehicle_assignment_directory() from public, anon;
grant execute on function public.set_my_transport_route_preferences(uuid[]) to authenticated;
grant execute on function public.list_my_transport_route_preferences() to authenticated;
grant execute on function public.list_driver_transport_route_preferences(uuid) to authenticated;
grant execute on function public.list_transport_departure_assignments() to authenticated;
grant execute on function public.list_vehicle_assignment_directory() to authenticated;

commit;

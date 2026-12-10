begin;

alter table public.driver_applications
  add column if not exists seating_capacity integer not null default 1
  check (seating_capacity between 1 and 200);
grant insert (seating_capacity) on public.driver_applications to authenticated;

-- Pending applicants may save route preferences after creating their application;
-- approved drivers can continue to update them from Driver Profile.
create or replace function public.set_my_transport_route_preferences(p_route_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_route_ids uuid[] := coalesce(p_route_ids, '{}'::uuid[]);
  v_distinct_count integer;
  v_latest_application_status text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.' using errcode = '28000';
  end if;

  select da.status into v_latest_application_status
  from public.driver_applications da
  where da.user_id = auth.uid()
  order by da.created_at desc
  limit 1;

  if not exists (select 1 from public.profiles p where p.id = auth.uid() and p.account_status = 'active')
     or v_latest_application_status is null
     or v_latest_application_status not in ('pending', 'approved')
     or (v_latest_application_status = 'approved' and not public.current_user_has_role('driver')) then
    raise exception 'An active pending or approved Driver application is required to set route preferences.'
      using errcode = '42501';
  end if;
  if cardinality(v_route_ids) > 20 then
    raise exception 'Choose no more than 20 routes.' using errcode = '22023';
  end if;
  if cardinality(v_route_ids) < 1 then
    raise exception 'Choose at least one published route.' using errcode = '22023';
  end if;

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

  perform pg_advisory_xact_lock(hashtext('sureseat-driver-route-preferences'), hashtext(auth.uid()::text));
  delete from public.driver_transport_route_preferences where driver_user_id = auth.uid();
  insert into public.driver_transport_route_preferences (driver_user_id, route_id)
  select auth.uid(), requested.route_id
  from unnest(v_route_ids) as requested(route_id);
  perform public.write_audit_log(
    'driver.transport_route_preferences_updated', auth.uid(),
    jsonb_build_object('route_ids', to_jsonb(v_route_ids))
  );
end;
$$;

create or replace function public.list_my_transport_route_preferences()
returns table (route_id uuid, route_name text, via text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_latest_application_status text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.' using errcode = '28000';
  end if;
  select da.status into v_latest_application_status
  from public.driver_applications da
  where da.user_id = auth.uid()
  order by da.created_at desc
  limit 1;
  if v_latest_application_status is null
     or v_latest_application_status not in ('pending', 'approved')
     or (v_latest_application_status = 'approved' and not public.current_user_has_role('driver')) then
    raise exception 'An active pending or approved Driver application is required.' using errcode = '42501';
  end if;

  return query
  select r.id, r.name, r.via
  from public.driver_transport_route_preferences pref
  join public.transport_routes r on r.id = pref.route_id and r.status = 'published'
  where pref.driver_user_id = auth.uid()
  order by r.name, r.via;
end;
$$;

create function public.list_pending_driver_route_preferences()
returns table (driver_user_id uuid, route_id uuid, route_name text, via text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not (
    public.current_user_has_role('administrator')
    or public.current_user_has_role('super_admin')
    or public.current_user_has_permission('drivers.approve')
  ) then
    raise exception 'You do not have permission to review Driver applications.' using errcode = '42501';
  end if;
  return query
  select pref.driver_user_id, r.id, r.name, r.via
  from public.driver_transport_route_preferences pref
  join public.transport_routes r on r.id = pref.route_id and r.status = 'published'
  where exists (
    select 1 from public.driver_applications da
    where da.user_id = pref.driver_user_id and da.status = 'pending'
  )
  order by pref.driver_user_id, r.name, r.via;
end;
$$;

create or replace function public.search_available_transport_departures(
  p_route_id uuid,
  p_travel_date date,
  p_departure_window text,
  p_pickup_stop_index integer,
  p_dropoff_stop_index integer
)
returns table (
  departure_id uuid,
  departure_time time,
  vehicle text,
  driver text,
  available_seats integer,
  fare numeric
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.current_account_can_create_bookings()
     or not public.current_user_has_role('passenger') then
    raise exception 'An eligible passenger account is required.' using errcode = '42501';
  end if;
  if p_departure_window not in ('Morning', 'Evening')
     or p_pickup_stop_index is null or p_dropoff_stop_index is null
     or p_pickup_stop_index < 0 or p_dropoff_stop_index <= p_pickup_stop_index then
    raise exception 'Choose a valid departure window and ordered route stops.' using errcode = '22023';
  end if;

  return query
  select d.id, d.departure_time, v.vehicle_type, coalesce(driver_profile.full_name, 'Assigned driver'),
         capacity.available_seats, r.full_route_fare::numeric
  from public.transport_departures d
  join public.transport_routes r on r.id = d.route_id and r.status = 'published'
  join public.vehicles v on v.id = d.vehicle_id
  join public.profiles driver_profile on driver_profile.id = d.driver_user_id
  cross join lateral (
    select min(d.capacity - occupancy.occupied)::integer as available_seats
    from generate_series(p_pickup_stop_index, p_dropoff_stop_index - 1) as segment(stop_index)
    cross join lateral (
      select count(*)::integer as occupied
      from public.transport_bookings b
      where b.departure_id = d.id
        and b.pickup_stop_index <= segment.stop_index
        and b.dropoff_stop_index > segment.stop_index
        and (b.status = 'confirmed'
          or (b.status = 'pending_payment' and b.hold_expires_at > now()))
    ) occupancy
  ) capacity
  where d.route_id = p_route_id
    and d.travel_date = p_travel_date
    and d.status = 'scheduled'
    and (d.travel_date > current_date or d.departure_time > localtime)
    and ((p_departure_window = 'Morning' and d.departure_time < time '12:00')
      or (p_departure_window = 'Evening' and d.departure_time >= time '12:00'))
    and r.full_route_fare > 0
    and p_dropoff_stop_index < (
      select count(*) from public.transport_route_stops s where s.route_id = d.route_id
    )
    and exists (select 1 from public.transport_route_stops s
      where s.route_id = d.route_id and s.stop_index = p_pickup_stop_index)
    and exists (select 1 from public.transport_route_stops s
      where s.route_id = d.route_id and s.stop_index = p_dropoff_stop_index)
    and capacity.available_seats > 0
  order by d.departure_time;
end;
$$;

create or replace function public.list_my_transport_bookings(
  p_page integer default 1,
  p_page_size integer default 20
)
returns table (
  booking_id uuid,
  booking_code text,
  status text,
  route_id uuid,
  route_name text,
  pickup text,
  dropoff text,
  travel_date date,
  departure_time time,
  departure_id uuid,
  vehicle text,
  driver text,
  fare numeric,
  created_at timestamptz,
  hold_expires_at timestamptz,
  total_count bigint
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.current_user_has_role('passenger') then
    raise exception 'Passenger authentication is required.' using errcode = '42501';
  end if;
  if p_page is null or p_page < 1 or p_page_size is null or p_page_size not between 1 and 100 then
    raise exception 'Page and page size are invalid.' using errcode = '22023';
  end if;

  update public.transport_bookings b
  set status = 'expired'
  where b.passenger_user_id = auth.uid()
    and b.status = 'pending_payment' and b.hold_expires_at <= clock_timestamp();

  return query
  select b.id, b.booking_code, b.status, r.id, r.name, ps.stop_name, ds.stop_name,
         d.travel_date, d.departure_time, d.id, v.vehicle_type,
         coalesce(driver_profile.full_name, 'Assigned driver'),
         b.fare, b.created_at, b.hold_expires_at, count(*) over()
  from public.transport_bookings b
  join public.transport_departures d on d.id = b.departure_id
  join public.transport_routes r on r.id = d.route_id
  join public.vehicles v on v.id = d.vehicle_id
  join public.profiles driver_profile on driver_profile.id = d.driver_user_id
  join public.transport_route_stops ps on ps.route_id = d.route_id and ps.stop_index = b.pickup_stop_index
  join public.transport_route_stops ds on ds.route_id = d.route_id and ds.stop_index = b.dropoff_stop_index
  where b.passenger_user_id = auth.uid()
  order by b.created_at desc
  offset (p_page - 1) * p_page_size
  limit p_page_size;
end;
$$;

revoke all on function public.set_my_transport_route_preferences(uuid[]) from public, anon;
revoke all on function public.list_my_transport_route_preferences() from public, anon;
revoke all on function public.list_pending_driver_route_preferences() from public, anon;
revoke all on function public.search_available_transport_departures(uuid, date, text, integer, integer) from public, anon;
revoke all on function public.list_my_transport_bookings(integer, integer) from public, anon;
grant execute on function public.set_my_transport_route_preferences(uuid[]) to authenticated;
grant execute on function public.list_my_transport_route_preferences() to authenticated;
grant execute on function public.list_pending_driver_route_preferences() to authenticated;
grant execute on function public.search_available_transport_departures(uuid, date, text, integer, integer) to authenticated;
grant execute on function public.list_my_transport_bookings(integer, integer) to authenticated;

commit;

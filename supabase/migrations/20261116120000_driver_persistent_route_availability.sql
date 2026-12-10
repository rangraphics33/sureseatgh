-- Approved owner-drivers can remain online for a route/daypart without
-- choosing trip dates. Passenger searches materialize a dated shared trip.

begin;

alter table public.transport_departures
  alter column vehicle_id drop not null,
  add column driver_application_id uuid
    references public.driver_applications (id) on delete restrict;

alter table public.transport_departures
  add constraint transport_departures_vehicle_source_check
  check (num_nonnulls(vehicle_id, driver_application_id) = 1);

create index transport_departures_driver_application_idx
  on public.transport_departures (driver_application_id, travel_date desc)
  where driver_application_id is not null;

create function public.normalize_transport_departure_vehicle_source()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.vehicle_id is null and new.vehicle_id is not null then
    new.driver_application_id := null;
  end if;
  return new;
end;
$$;

create trigger transport_departures_normalize_vehicle_source
before update of vehicle_id on public.transport_departures
for each row execute function public.normalize_transport_departure_vehicle_source();

create table public.driver_transport_availability (
  driver_user_id uuid not null references auth.users (id) on delete cascade,
  route_id uuid not null references public.transport_routes (id) on delete restrict,
  departure_window text not null check (departure_window in ('Morning', 'Evening')),
  enabled_at timestamptz not null default now(),
  primary key (driver_user_id, departure_window)
);

alter table public.driver_transport_availability enable row level security;
revoke all on public.driver_transport_availability from public, anon, authenticated;

create or replace function public.set_my_transport_route_preferences(p_route_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_route_ids uuid[] := coalesce(p_route_ids, '{}'::uuid[]);
  v_latest_application_status text;
  v_previous_route_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.' using errcode = '28000';
  end if;

  select da.status into v_latest_application_status
  from public.driver_applications da
  where da.user_id = auth.uid()
  order by da.created_at desc, da.id desc
  limit 1;

  if not exists (
       select 1 from public.profiles p
       where p.id = auth.uid() and p.account_status = 'active'
     )
     or v_latest_application_status is null
     or v_latest_application_status not in ('pending', 'approved')
     or (v_latest_application_status = 'approved'
         and not public.current_user_has_role('driver')) then
    raise exception 'An active pending or approved Driver application is required to set a working route.'
      using errcode = '42501';
  end if;

  if cardinality(v_route_ids) <> 1 or v_route_ids[1] is null then
    raise exception 'Choose exactly one published route.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.transport_routes r
    where r.id = v_route_ids[1] and r.status = 'published'
      and r.full_route_fare > 0
  ) then
    raise exception 'The selected route is not published and priced for booking.'
      using errcode = '23514';
  end if;

  perform pg_advisory_xact_lock(
    hashtext('sureseat-driver-route-preferences'), hashtext(auth.uid()::text)
  );
  select pref.route_id into v_previous_route_id
  from public.driver_transport_route_preferences pref
  where pref.driver_user_id = auth.uid()
  limit 1;

  if v_previous_route_id is distinct from v_route_ids[1] then
    delete from public.driver_transport_availability
    where driver_user_id = auth.uid();
    update public.transport_departures d
    set status = 'cancelled'
    where d.driver_user_id = auth.uid()
      and d.driver_application_id is not null
      and d.status = 'scheduled'
      and not exists (
        select 1 from public.transport_bookings b
        where b.departure_id = d.id
          and (b.status in ('confirmed', 'completed')
            or (b.status = 'pending_payment' and b.hold_expires_at > now()))
      );
  end if;

  delete from public.driver_transport_route_preferences
  where driver_user_id = auth.uid();
  insert into public.driver_transport_route_preferences (driver_user_id, route_id)
  values (auth.uid(), v_route_ids[1]);
  perform public.write_audit_log(
    'driver.transport_route_preferences_updated', auth.uid(),
    jsonb_build_object('route_ids', to_jsonb(v_route_ids))
  );
end;
$$;

create function public.list_my_transport_availability()
returns text[]
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.current_user_has_role('driver') then
    raise exception 'An authorized driver account is required.' using errcode = '42501';
  end if;
  return coalesce((
    select array_agg(a.departure_window order by a.departure_window)
    from public.driver_transport_availability a
    where a.driver_user_id = auth.uid()
  ), '{}'::text[]);
end;
$$;

create function public.set_my_transport_availability(p_departure_windows text[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_windows text[];
  v_route_id uuid;
  v_route_count integer;
  v_application_id uuid;
  v_application_status text;
  v_profile_status text;
begin
  if auth.uid() is null or not public.current_user_has_role('driver') then
    raise exception 'An authorized driver account is required.' using errcode = '42501';
  end if;

  if exists (
    select 1 from unnest(coalesce(p_departure_windows, '{}'::text[])) as requested(value)
    where requested.value is null
      or requested.value not in ('Morning', 'Evening')
  ) then
    raise exception 'Choose Morning, Evening, both, or go offline.' using errcode = '22023';
  end if;

  select coalesce(array_agg(value order by value), '{}'::text[])
  into v_windows
  from (
    select distinct requested.value
    from unnest(coalesce(p_departure_windows, '{}'::text[])) as requested(value)
  ) normalized;
  if cardinality(v_windows) > 2 then
    raise exception 'Choose Morning, Evening, both, or go offline.' using errcode = '22023';
  end if;

  select da.id, da.status into v_application_id, v_application_status
  from public.driver_applications da
  where da.user_id = auth.uid()
  order by da.created_at desc, da.id desc
  limit 1;
  select p.account_status into v_profile_status
  from public.profiles p where p.id = auth.uid();
  if v_application_status is distinct from 'approved' then
    raise exception 'Only an approved driver can go online.' using errcode = '42501';
  end if;
  if cardinality(v_windows) > 0 and v_profile_status is distinct from 'active' then
    raise exception 'An active driver account is required to go online.' using errcode = '42501';
  end if;
  if cardinality(v_windows) > 0 and not exists (
    select 1 from public.driver_applications da
    where da.id = v_application_id
      and length(btrim(da.vehicle_type)) > 0
      and length(btrim(da.vehicle_registration_number)) > 0
      and da.seating_capacity between 1 and 200
      and (
        select count(distinct doc.document_type)
        from public.driver_application_documents doc
        where doc.application_id = da.id
          and doc.user_id = auth.uid()
      ) = 5
  ) then
    raise exception 'Your approved application must include its vehicle details and all required documents before going online.'
      using errcode = '23514';
  end if;

  select count(*)::integer, (array_agg(pref.route_id order by pref.route_id))[1]
  into v_route_count, v_route_id
  from public.driver_transport_route_preferences pref
  join public.transport_routes r
    on r.id = pref.route_id and r.status = 'published' and r.full_route_fare > 0
  where pref.driver_user_id = auth.uid();
  if cardinality(v_windows) > 0 and v_route_count <> 1 then
    raise exception 'Choose and save exactly one published, priced working route before going online.'
      using errcode = '23514';
  end if;

  perform pg_advisory_xact_lock(
    hashtext('sureseat-driver-route-preferences'), hashtext(auth.uid()::text)
  );
  delete from public.driver_transport_availability a
  where a.driver_user_id = auth.uid()
    and (cardinality(v_windows) = 0
      or a.departure_window <> all(v_windows)
      or a.route_id <> v_route_id);
  insert into public.driver_transport_availability (
    driver_user_id, route_id, departure_window
  )
  select auth.uid(), v_route_id, requested.value
  from unnest(v_windows) as requested(value)
  on conflict (driver_user_id, departure_window)
  do update set route_id = excluded.route_id, enabled_at = now();

  update public.transport_departures d
  set status = 'cancelled'
  where d.driver_user_id = auth.uid()
    and d.driver_application_id is not null
    and d.status = 'scheduled'
    and not exists (
      select 1 from public.driver_transport_availability a
      where a.driver_user_id = d.driver_user_id
        and a.route_id = d.route_id
        and a.departure_window = case
          when d.departure_time < time '12:00' then 'Morning'
          else 'Evening'
        end
    )
    and not exists (
      select 1 from public.transport_bookings b
      where b.departure_id = d.id
        and (b.status in ('confirmed', 'completed')
          or (b.status = 'pending_payment' and b.hold_expires_at > now()))
    );

  perform public.write_audit_log(
    case when cardinality(v_windows) = 0
      then 'driver.transport_availability_offline'
      else 'driver.transport_availability_updated' end,
    auth.uid(),
    jsonb_build_object('route_id', v_route_id, 'departure_windows', to_jsonb(v_windows))
  );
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
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.current_account_can_create_bookings()
     or not public.current_user_has_role('passenger') then
    raise exception 'An eligible passenger account is required.' using errcode = '42501';
  end if;
  if p_route_id is null or p_travel_date is null or p_travel_date < current_date
     or p_departure_window not in ('Morning', 'Evening')
     or p_pickup_stop_index is null or p_dropoff_stop_index is null
     or p_pickup_stop_index < 0 or p_dropoff_stop_index <= p_pickup_stop_index then
    raise exception 'Choose a valid travel date, departure window, and ordered route stops.'
      using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.transport_routes r
    where r.id = p_route_id and r.status = 'published' and r.full_route_fare > 0
  ) then
    raise exception 'The selected route is not published and priced for booking.'
      using errcode = '23514';
  end if;
  if p_dropoff_stop_index >= (
    select count(*) from public.transport_route_stops s where s.route_id = p_route_id
  ) or not exists (
    select 1 from public.transport_route_stops s
    where s.route_id = p_route_id and s.stop_index = p_pickup_stop_index
  ) or not exists (
    select 1 from public.transport_route_stops s
    where s.route_id = p_route_id and s.stop_index = p_dropoff_stop_index
  ) then
    raise exception 'Choose pickup and destination stops on the selected route.'
      using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('sureseat-transport-departures')::bigint);
  insert into public.transport_departures (
    route_id, travel_date, departure_time, driver_user_id, vehicle_id,
    driver_application_id, status, capacity, created_by
  )
  select a.route_id, p_travel_date,
         case when a.departure_window = 'Morning' then time '00:00' else time '12:00' end,
         a.driver_user_id, null, da.id, 'scheduled', da.seating_capacity, a.driver_user_id
  from public.driver_transport_availability a
  join public.driver_transport_route_preferences pref
    on pref.driver_user_id = a.driver_user_id and pref.route_id = a.route_id
  join public.profiles driver_profile
    on driver_profile.id = a.driver_user_id and driver_profile.account_status = 'active'
  join public.user_roles ur
    on ur.user_id = a.driver_user_id and ur.role = 'driver'
  join lateral (
    select latest.id, latest.status, latest.seating_capacity,
           latest.vehicle_type, latest.vehicle_registration_number
    from public.driver_applications latest
    where latest.user_id = a.driver_user_id
    order by latest.created_at desc, latest.id desc
    limit 1
  ) da on da.status = 'approved'
  where a.route_id = p_route_id
    and a.departure_window = p_departure_window
    and (p_travel_date > current_date
      or (p_departure_window = 'Morning' and localtime < time '12:00')
      or p_departure_window = 'Evening')
    and da.seating_capacity between 1 and 200
    and length(btrim(da.vehicle_type)) > 0
    and length(btrim(da.vehicle_registration_number)) > 0
    and (
      select count(distinct doc.document_type)
      from public.driver_application_documents doc
      where doc.application_id = da.id and doc.user_id = a.driver_user_id
    ) = 5
    and not exists (
      select 1 from public.transport_departures existing
      where existing.driver_user_id = a.driver_user_id
        and existing.travel_date = p_travel_date
        and existing.status in ('scheduled', 'boarding', 'in_progress')
        and ((a.departure_window = 'Morning' and existing.departure_time < time '12:00')
          or (a.departure_window = 'Evening' and existing.departure_time >= time '12:00'))
    );

  return query
  select d.id, d.departure_time,
         coalesce(v.vehicle_type, da.vehicle_type),
         coalesce(nullif(btrim(driver_profile.full_name), ''), 'Driver account'),
         capacity.available_seats, r.full_route_fare::numeric
  from public.transport_departures d
  join public.transport_routes r on r.id = d.route_id and r.status = 'published'
  join public.profiles driver_profile on driver_profile.id = d.driver_user_id
  left join public.vehicles v on v.id = d.vehicle_id
  left join public.driver_applications da on da.id = d.driver_application_id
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
    and ((d.driver_application_id is null
        and (d.travel_date > current_date or d.departure_time > localtime))
      or (d.driver_application_id is not null
        and (d.travel_date > current_date
          or (p_departure_window = 'Morning' and localtime < time '12:00')
          or p_departure_window = 'Evening')))
    and ((p_departure_window = 'Morning' and d.departure_time < time '12:00')
      or (p_departure_window = 'Evening' and d.departure_time >= time '12:00'))
    and (d.driver_application_id is null or exists (
      select 1 from public.driver_transport_availability a
      where a.driver_user_id = d.driver_user_id
        and a.route_id = d.route_id
        and a.departure_window = p_departure_window
    ))
    and p_dropoff_stop_index < (
      select count(*) from public.transport_route_stops s where s.route_id = d.route_id
    )
    and exists (
      select 1 from public.transport_route_stops s
      where s.route_id = d.route_id and s.stop_index = p_pickup_stop_index
    )
    and exists (
      select 1 from public.transport_route_stops s
      where s.route_id = d.route_id and s.stop_index = p_dropoff_stop_index
    )
    and capacity.available_seats > 0
  order by d.departure_time, d.id;
end;
$$;

create or replace function public.create_transport_booking_hold(
  p_idempotency_key text,
  p_departure_id uuid,
  p_pickup_stop_index integer,
  p_dropoff_stop_index integer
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
  hold_expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_departure public.transport_departures%rowtype;
  v_existing public.transport_bookings%rowtype;
  v_booking_id uuid;
  v_booking_code text;
  v_fare numeric(10,2);
  v_pickup text;
  v_dropoff text;
  v_available integer;
  v_now timestamptz;
begin
  if auth.uid() is null or not public.current_account_can_create_bookings()
     or not public.current_user_has_role('passenger') then
    raise exception 'An eligible passenger account is required.' using errcode = '42501';
  end if;
  if p_idempotency_key is null or length(btrim(p_idempotency_key)) not between 8 and 200
     or p_departure_id is null or p_pickup_stop_index is null
     or p_dropoff_stop_index is null or p_pickup_stop_index < 0
     or p_dropoff_stop_index <= p_pickup_stop_index then
    raise exception 'Booking request details are invalid.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text || ':' || btrim(p_idempotency_key), 0));
  v_now := clock_timestamp();
  select * into v_existing
  from public.transport_bookings b
  where b.passenger_user_id = auth.uid() and b.idempotency_key = btrim(p_idempotency_key);
  if found then
    if v_existing.departure_id <> p_departure_id
       or v_existing.pickup_stop_index <> p_pickup_stop_index
       or v_existing.dropoff_stop_index <> p_dropoff_stop_index then
      raise exception 'The idempotency key was already used for a different booking request.'
        using errcode = '23505';
    end if;
    if v_existing.status = 'pending_payment' and v_existing.hold_expires_at <= v_now then
      update public.transport_bookings b set status = 'expired'
      where b.id = v_existing.id returning b.* into v_existing;
    end if;
    booking_id := v_existing.id;
    booking_code := v_existing.booking_code;
    status := v_existing.status;
    select r.id, r.name, ps.stop_name, ds.stop_name, d.travel_date, d.departure_time,
           d.id, coalesce(v.vehicle_type, da.vehicle_type),
           coalesce(nullif(btrim(driver_profile.full_name), ''), 'Driver account')
    into route_id, route_name, pickup, dropoff, travel_date, departure_time,
         departure_id, vehicle, driver
    from public.transport_departures d
    join public.transport_routes r on r.id = d.route_id
    left join public.vehicles v on v.id = d.vehicle_id
    left join public.driver_applications da on da.id = d.driver_application_id
    join public.profiles driver_profile on driver_profile.id = d.driver_user_id
    join public.transport_route_stops ps
      on ps.route_id = d.route_id and ps.stop_index = v_existing.pickup_stop_index
    join public.transport_route_stops ds
      on ds.route_id = d.route_id and ds.stop_index = v_existing.dropoff_stop_index
    where d.id = v_existing.departure_id;
    fare := v_existing.fare;
    created_at := v_existing.created_at;
    hold_expires_at := v_existing.hold_expires_at;
    return next;
    return;
  end if;

  select * into v_departure
  from public.transport_departures d
  where d.id = p_departure_id
  for update;
  v_now := clock_timestamp();
  if not found or v_departure.status <> 'scheduled'
     or v_departure.travel_date < v_now::date
     or (v_departure.travel_date = v_now::date and (
       (v_departure.driver_application_id is null
         and v_departure.departure_time <= v_now::time)
       or (v_departure.driver_application_id is not null
         and v_departure.departure_time < time '12:00'
         and v_now::time >= time '12:00')
     )) then
    raise exception 'This departure is no longer available for booking.' using errcode = 'P0002';
  end if;

  if v_departure.driver_application_id is not null and not exists (
    select 1
    from public.driver_applications da
    join public.driver_transport_availability a
      on a.driver_user_id = da.user_id
     and a.route_id = v_departure.route_id
     and a.departure_window = case
       when v_departure.departure_time < time '12:00' then 'Morning'
       else 'Evening'
     end
    join public.user_roles ur on ur.user_id = da.user_id and ur.role = 'driver'
    join public.profiles p on p.id = da.user_id and p.account_status = 'active'
    where da.id = v_departure.driver_application_id
      and da.status = 'approved'
  ) then
    raise exception 'This driver is no longer online for the selected route and time.'
      using errcode = 'P0002';
  end if;

  select r.full_route_fare into v_fare
  from public.transport_routes r
  where r.id = v_departure.route_id and r.status = 'published';
  if not found or v_fare is null or v_fare <= 0 then
    raise exception 'This route is not available for booking.' using errcode = '23514';
  end if;

  select s.stop_name into v_pickup from public.transport_route_stops s
  where s.route_id = v_departure.route_id and s.stop_index = p_pickup_stop_index;
  if not found then
    raise exception 'The pickup stop is not on this route.' using errcode = '22023';
  end if;
  select s.stop_name into v_dropoff from public.transport_route_stops s
  where s.route_id = v_departure.route_id and s.stop_index = p_dropoff_stop_index;
  if not found then
    raise exception 'The drop-off stop is not on this route.' using errcode = '22023';
  end if;

  update public.transport_bookings b
  set status = 'expired'
  where b.departure_id = v_departure.id
    and b.status = 'pending_payment'
    and b.hold_expires_at <= v_now;

  select min(v_departure.capacity - occupancy.occupied)::integer into v_available
  from generate_series(p_pickup_stop_index, p_dropoff_stop_index - 1) as segment(stop_index)
  cross join lateral (
    select count(*)::integer as occupied
    from public.transport_bookings b
    where b.departure_id = v_departure.id
      and b.pickup_stop_index <= segment.stop_index
      and b.dropoff_stop_index > segment.stop_index
      and (b.status = 'confirmed'
        or (b.status = 'pending_payment' and b.hold_expires_at > v_now))
  ) occupancy;
  if v_available is null or v_available <= 0 then
    raise exception 'There are no seats available for every segment of this journey.' using errcode = '23514';
  end if;

  v_booking_code := 'SS' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
  insert into public.transport_bookings(
    departure_id, passenger_user_id, booking_code, pickup_stop_index,
    dropoff_stop_index, fare, status, idempotency_key, created_at, hold_expires_at
  ) values (
    v_departure.id, auth.uid(), v_booking_code, p_pickup_stop_index,
    p_dropoff_stop_index, v_fare, 'pending_payment', btrim(p_idempotency_key),
    v_now, v_now + interval '10 minutes'
  ) returning id into v_booking_id;

  perform public.write_audit_log(
    'transport_booking.hold_created', auth.uid(),
    jsonb_build_object('booking_id', v_booking_id, 'departure_id', v_departure.id,
      'pickup_stop_index', p_pickup_stop_index, 'dropoff_stop_index', p_dropoff_stop_index,
      'fare', v_fare)
  );

  booking_id := v_booking_id;
  booking_code := v_booking_code;
  status := 'pending_payment';
  route_id := v_departure.route_id;
  select r.name into route_name from public.transport_routes r where r.id = route_id;
  pickup := v_pickup;
  dropoff := v_dropoff;
  travel_date := v_departure.travel_date;
  departure_time := v_departure.departure_time;
  departure_id := v_departure.id;
  select coalesce(v.vehicle_type, da.vehicle_type) into vehicle
  from public.transport_departures d
  left join public.vehicles v on v.id = d.vehicle_id
  left join public.driver_applications da on da.id = d.driver_application_id
  where d.id = v_departure.id;
  select coalesce(nullif(btrim(p.full_name), ''), 'Driver account') into driver
  from public.profiles p where p.id = v_departure.driver_user_id;
  fare := v_fare;
  created_at := v_now;
  hold_expires_at := v_now + interval '10 minutes';
  return next;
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
         d.travel_date, d.departure_time, d.id,
         coalesce(v.vehicle_type, da.vehicle_type),
         coalesce(nullif(btrim(driver_profile.full_name), ''), 'Driver account'),
         b.fare, b.created_at, b.hold_expires_at, count(*) over()
  from public.transport_bookings b
  join public.transport_departures d on d.id = b.departure_id
  join public.transport_routes r on r.id = d.route_id
  left join public.vehicles v on v.id = d.vehicle_id
  left join public.driver_applications da on da.id = d.driver_application_id
  join public.profiles driver_profile on driver_profile.id = d.driver_user_id
  join public.transport_route_stops ps
    on ps.route_id = d.route_id and ps.stop_index = b.pickup_stop_index
  join public.transport_route_stops ds
    on ds.route_id = d.route_id and ds.stop_index = b.dropoff_stop_index
  where b.passenger_user_id = auth.uid()
  order by b.created_at desc
  offset (p_page - 1) * p_page_size
  limit p_page_size;
end;
$$;

create or replace function public.list_my_transport_departures()
returns table (
  departure_id uuid,
  route_id uuid,
  route_name text,
  route_via text,
  travel_date date,
  departure_time time,
  status text,
  capacity integer,
  vehicle_registration text,
  vehicle_type text,
  confirmed_passengers integer,
  boarded_passengers integer,
  completion_requests integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.current_user_has_role('driver') then
    raise exception 'An authorized driver account is required.' using errcode = '42501';
  end if;

  return query
  select d.id, d.route_id, r.name, r.via, d.travel_date, d.departure_time,
         d.status, d.capacity, coalesce(v.registration_number, da.vehicle_registration_number),
         coalesce(v.vehicle_type, da.vehicle_type),
         (count(b.id) filter (where b.status in ('confirmed', 'completed')))::integer,
         (count(b.id) filter (where b.journey_status in ('boarded', 'completion_requested', 'completed')))::integer,
         (count(b.id) filter (where b.journey_status = 'completion_requested'))::integer
  from public.transport_departures d
  join public.transport_routes r on r.id = d.route_id
  left join public.vehicles v on v.id = d.vehicle_id
  left join public.driver_applications da on da.id = d.driver_application_id
  left join public.transport_bookings b on b.departure_id = d.id
    and b.status in ('confirmed', 'completed')
  where d.driver_user_id = auth.uid()
    and d.status in ('scheduled', 'boarding', 'in_progress', 'completed')
    and (d.travel_date >= current_date or d.status = 'in_progress')
  group by d.id, r.id, v.id, da.id
  order by d.travel_date, d.departure_time;
end;
$$;

create or replace function public.driver_start_transport_departure(p_departure_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_departure public.transport_departures%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  if auth.uid() is null or not public.current_user_has_role('driver') then
    raise exception 'An authorized driver account is required.' using errcode = '42501';
  end if;

  select * into v_departure
  from public.transport_departures d
  where d.id = p_departure_id and d.driver_user_id = auth.uid()
  for update;
  if not found then
    raise exception 'Assigned departure not found.' using errcode = 'P0002';
  end if;
  if v_departure.status = 'in_progress' then return; end if;
  if v_departure.status <> 'boarding' then
    raise exception 'Open boarding before starting this trip.' using errcode = '23514';
  end if;
  if v_departure.travel_date > v_now::date
     or (v_departure.travel_date = v_now::date and (
       (v_departure.driver_application_id is null
         and v_departure.departure_time > v_now::time)
       or (v_departure.driver_application_id is not null
         and ((v_departure.departure_time < time '12:00' and v_now::time >= time '12:00')
           or (v_departure.departure_time >= time '12:00' and v_now::time < time '12:00')))
     )) then
    raise exception 'This departure cannot start outside its scheduled daypart.'
      using errcode = '23514';
  end if;

  update public.transport_departures set status = 'in_progress' where id = p_departure_id;
  perform public.write_audit_log(
    'transport_departure.started', auth.uid(),
    jsonb_build_object('departure_id', p_departure_id, 'travel_date', v_departure.travel_date,
      'departure_time', v_departure.departure_time)
  );
end;
$$;

revoke all on function public.set_my_transport_route_preferences(uuid[]) from public, anon;
revoke all on function public.list_my_transport_availability() from public, anon;
revoke all on function public.set_my_transport_availability(text[]) from public, anon;
revoke all on function public.search_available_transport_departures(uuid, date, text, integer, integer)
  from public, anon;
revoke all on function public.create_transport_booking_hold(text, uuid, integer, integer)
  from public, anon;
revoke all on function public.list_my_transport_bookings(integer, integer) from public, anon;
revoke all on function public.list_my_transport_departures() from public, anon;
revoke all on function public.driver_start_transport_departure(uuid) from public, anon;

grant execute on function public.set_my_transport_route_preferences(uuid[]) to authenticated;
grant execute on function public.list_my_transport_availability() to authenticated;
grant execute on function public.set_my_transport_availability(text[]) to authenticated;
grant execute on function public.search_available_transport_departures(uuid, date, text, integer, integer)
  to authenticated;
grant execute on function public.create_transport_booking_hold(text, uuid, integer, integer)
  to authenticated;
grant execute on function public.list_my_transport_bookings(integer, integer) to authenticated;
grant execute on function public.list_my_transport_departures() to authenticated;
grant execute on function public.driver_start_transport_departure(uuid) to authenticated;

commit;

-- A driver works one published route and may publish a dated shared departure
-- only after approval, vehicle assignment, and all required vehicle documents.
-- Passenger journeys continue to book seats on transport_departures.

begin;

create or replace function public.set_my_transport_route_preferences(p_route_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_route_ids uuid[] := coalesce(p_route_ids, '{}'::uuid[]);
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
  ) then
    raise exception 'The selected route is not published and available.' using errcode = '23514';
  end if;

  perform pg_advisory_xact_lock(hashtext('sureseat-driver-route-preferences'), hashtext(auth.uid()::text));
  delete from public.driver_transport_route_preferences where driver_user_id = auth.uid();
  insert into public.driver_transport_route_preferences (driver_user_id, route_id)
  values (auth.uid(), v_route_ids[1]);
  perform public.write_audit_log(
    'driver.transport_route_preferences_updated', auth.uid(),
    jsonb_build_object('route_ids', to_jsonb(v_route_ids))
  );
end;
$$;

create function public.driver_schedule_transport_departure(
  p_travel_date date,
  p_departure_time time
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_route_id uuid;
  v_route_count integer;
  v_vehicle_id uuid;
  v_capacity integer;
  v_departure_id uuid;
  v_existing_departure_id uuid;
  v_application_status text;
begin
  if v_user_id is null then
    raise exception 'Authentication required.' using errcode = '28000';
  end if;
  select da.status into v_application_status
  from public.driver_applications da
  where da.user_id = v_user_id
  order by da.created_at desc
  limit 1;
  if not public.current_user_has_role('driver')
     or v_application_status is distinct from 'approved'
     or not exists (
       select 1 from public.profiles p
       where p.id = v_user_id and p.account_status = 'active'
     ) then
    raise exception 'Only an active, approved driver can publish a departure.' using errcode = '42501';
  end if;
  if p_travel_date is null or p_departure_time is null
     or p_travel_date < current_date
     or (p_travel_date = current_date and p_departure_time <= localtime) then
    raise exception 'Choose a future date and time for this departure.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('sureseat-driver-route-preferences'), hashtext(v_user_id::text));
  select count(*)::integer, (array_agg(pref.route_id))[1]
  into v_route_count, v_route_id
  from public.driver_transport_route_preferences pref
  join public.transport_routes r on r.id = pref.route_id
  where pref.driver_user_id = v_user_id and r.status = 'published'
    and r.full_route_fare > 0;
  if v_route_count <> 1 then
    raise exception 'Choose and save exactly one published, priced working route before publishing a departure.'
      using errcode = '23514';
  end if;

  select v.id, v.seating_capacity
  into v_vehicle_id, v_capacity
  from public.vehicle_assignments va
  join public.vehicles v on v.id = va.vehicle_id and v.status = 'active'
  join public.profiles p on p.id = va.driver_user_id and p.account_status = 'active'
  join public.user_roles ur on ur.user_id = va.driver_user_id and ur.role = 'driver'
  where va.driver_user_id = v_user_id and va.ended_at is null
    and not exists (
      select 1
      from unnest(array['registration', 'insurance', 'roadworthiness']::text[]) as required(document_type)
      where not exists (
        select 1 from public.vehicle_documents vd
        where vd.vehicle_id = v.id
          and vd.document_type = required.document_type
          and vd.review_status = 'approved'
          and (vd.document_type = 'registration' or vd.expiry_date >= p_travel_date)
          and not exists (
            select 1 from public.vehicle_documents newer
            where newer.vehicle_id = vd.vehicle_id
              and newer.document_type = vd.document_type
              and newer.uploaded_at > vd.uploaded_at
          )
      )
    );
  if not found then
    raise exception 'No eligible assigned vehicle is available. Ask operations to assign a vehicle and approve its current documents.'
      using errcode = '23514';
  end if;

  -- Use the same transaction lock as the Admin scheduler so driver and Admin
  -- submissions cannot reserve the same driver or vehicle at the same time.
  perform pg_advisory_xact_lock(hashtext('sureseat-transport-departures')::bigint);
  if exists (
    select 1 from public.transport_departures d
    where d.travel_date = p_travel_date and d.departure_time = p_departure_time
      and d.status in ('scheduled', 'boarding', 'in_progress')
      and (d.driver_user_id = v_user_id or d.vehicle_id = v_vehicle_id)
  ) then
    select d.id into v_existing_departure_id
    from public.transport_departures d
    where d.travel_date = p_travel_date and d.departure_time = p_departure_time
      and d.status in ('scheduled', 'boarding', 'in_progress')
      and d.driver_user_id = v_user_id and d.vehicle_id = v_vehicle_id
      and d.route_id = v_route_id
    limit 1;
    if v_existing_departure_id is not null then
      return v_existing_departure_id;
    end if;
    raise exception 'You or your vehicle already has a departure at that date and time.'
      using errcode = '23505';
  end if;

  insert into public.transport_departures (
    route_id, travel_date, departure_time, driver_user_id, vehicle_id,
    status, capacity, created_by
  ) values (
    v_route_id, p_travel_date, p_departure_time, v_user_id, v_vehicle_id,
    'scheduled', v_capacity, v_user_id
  ) returning id into v_departure_id;

  perform public.write_audit_log(
    'transport_departure.driver_published', v_user_id,
    jsonb_build_object('departure_id', v_departure_id, 'route_id', v_route_id,
      'vehicle_id', v_vehicle_id, 'travel_date', p_travel_date,
      'departure_time', p_departure_time)
  );
  return v_departure_id;
end;
$$;

revoke all on function public.set_my_transport_route_preferences(uuid[]) from public, anon;
revoke all on function public.driver_schedule_transport_departure(date, time) from public, anon;
grant execute on function public.set_my_transport_route_preferences(uuid[]) to authenticated;
grant execute on function public.driver_schedule_transport_departure(date, time) to authenticated;

commit;

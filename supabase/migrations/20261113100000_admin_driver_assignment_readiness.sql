-- Keep approved driver records and operational eligibility in sync, and let
-- Admin inspect which passengers are assigned to a scheduled departure.

begin;

-- Historical approvals made before role synchronization was consistently
-- used must receive the same driver role as a current RPC-based approval.
insert into public.user_roles (user_id, role, granted_by)
select latest.user_id, 'driver', latest.reviewed_by
from (
  select distinct on (da.user_id)
    da.user_id, da.status, da.reviewed_by
  from public.driver_applications da
  order by da.user_id, da.created_at desc, da.id desc
) latest
join public.profiles p on p.id = latest.user_id and p.account_status = 'active'
where latest.status = 'approved' and latest.reviewed_by is not null
on conflict (user_id, role) do nothing;

create or replace function public.list_eligible_vehicle_drivers()
returns table (driver_user_id uuid, full_name text)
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
  select ur.user_id, coalesce(p.full_name, 'Driver account')
  from public.user_roles ur
  join public.profiles p on p.id = ur.user_id and p.account_status = 'active'
  join lateral (
    select da.status
    from public.driver_applications da
    where da.user_id = ur.user_id
    order by da.created_at desc, da.id desc
    limit 1
  ) latest_application on latest_application.status = 'approved'
  where ur.role = 'driver'
  order by coalesce(p.full_name, 'Driver account'), ur.user_id;
end;
$$;

create or replace function public.list_transport_departure_assignments()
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
  join lateral (
    select da.status
    from public.driver_applications da
    where da.user_id = va.driver_user_id
    order by da.created_at desc, da.id desc
    limit 1
  ) latest_application on latest_application.status = 'approved'
  left join public.driver_transport_route_preferences pref on pref.driver_user_id = va.driver_user_id
  where va.ended_at is null
    and not exists (
      select 1
      from unnest(array['registration', 'insurance', 'roadworthiness']::text[]) as required(document_type)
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

create function public.admin_list_transport_departure_manifest(p_departure_id uuid)
returns table (
  booking_id uuid,
  passenger_name text,
  pickup_stop text,
  dropoff_stop text,
  booking_status text,
  journey_status text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not (
    public.current_user_has_permission('bookings.read')
    or public.current_user_has_permission('routes.manage')
  ) then
    raise exception 'You do not have permission to view this departure manifest.' using errcode = '42501';
  end if;
  if p_departure_id is null or not exists (
    select 1 from public.transport_departures d where d.id = p_departure_id
  ) then
    raise exception 'Departure not found.' using errcode = 'P0002';
  end if;

  return query
  select b.id, coalesce(p.full_name, 'Passenger account'), pickup.stop_name,
         dropoff.stop_name, b.status, b.journey_status
  from public.transport_bookings b
  join public.transport_departures d on d.id = b.departure_id
  join public.profiles p on p.id = b.passenger_user_id
  join public.transport_route_stops pickup
    on pickup.route_id = d.route_id
   and pickup.stop_index = b.pickup_stop_index
  join public.transport_route_stops dropoff
    on dropoff.route_id = d.route_id
   and dropoff.stop_index = b.dropoff_stop_index
  where b.departure_id = p_departure_id
    and b.status in ('confirmed', 'completed')
  order by b.pickup_stop_index, b.dropoff_stop_index, b.created_at;
end;
$$;

revoke all on function public.list_eligible_vehicle_drivers() from public, anon;
revoke all on function public.list_transport_departure_assignments() from public, anon;
revoke all on function public.admin_list_transport_departure_manifest(uuid) from public, anon;
grant execute on function public.list_eligible_vehicle_drivers() to authenticated;
grant execute on function public.list_transport_departure_assignments() to authenticated;
grant execute on function public.admin_list_transport_departure_manifest(uuid) to authenticated;

commit;

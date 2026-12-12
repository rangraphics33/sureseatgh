-- Return journey and subscription state from the same owner-scoped RPC.
-- The existing RETURNS TABLE contract cannot be changed with CREATE OR
-- REPLACE, so replace the function explicitly and restore its safe grant.
begin;

drop function if exists public.list_my_transport_bookings(integer, integer);

create function public.list_my_transport_bookings(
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
  journey_status text,
  subscription_id uuid,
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
         b.fare, b.created_at, b.hold_expires_at, b.journey_status,
         b.subscription_id, count(*) over()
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

revoke all on function public.list_my_transport_bookings(integer, integer) from public, anon;
grant execute on function public.list_my_transport_bookings(integer, integer) to authenticated;
notify pgrst, 'reload schema';

commit;

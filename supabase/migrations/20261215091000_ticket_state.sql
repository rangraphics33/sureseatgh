begin;
create function public.my_ticket_state(p_booking_id uuid) returns text
language sql stable security definer set search_path='' as $$
 select case
 when b.status <> 'confirmed' then b.status
 when b.journey_status in ('completed','completion_requested') then b.journey_status
 when d.status in ('cancelled','completed') then d.status
 when b.journey_status='boarded' then case when d.status='in_progress' then 'in_progress' else 'waiting' end
 when d.travel_date < (now() at time zone 'Africa/Accra')::date or d.status='in_progress' then 'expired'
 else d.status end
 from public.transport_bookings b join public.transport_departures d on d.id=b.departure_id
 where b.id=p_booking_id and b.passenger_user_id=auth.uid() and public.current_user_has_role('passenger')
$$;
revoke all on function public.my_ticket_state(uuid) from public,anon;
grant execute on function public.my_ticket_state(uuid) to authenticated;
commit;

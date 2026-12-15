select r.user_id, p.passenger_enrolled_at,
 exists(select from public.transport_bookings b where b.passenger_user_id=r.user_id) as has_bookings,
 exists(select from public.transport_subscriptions s where s.passenger_user_id=r.user_id) as has_subscriptions
from public.user_roles r join public.profiles p on p.id=r.user_id
where r.role='passenger' and (exists(select from public.user_roles d where d.role='driver' and d.user_id=r.user_id)
or exists(select from public.driver_applications a where a.user_id=r.user_id));
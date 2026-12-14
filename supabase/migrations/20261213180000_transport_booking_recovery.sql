-- Review against the deployed definitions before applying. No table rewrite.
begin;
create index if not exists transport_booking_passenger_segment_lookup
on public.transport_bookings(departure_id,passenger_user_id,pickup_stop_index,dropoff_stop_index)
where status in ('confirmed','pending_payment');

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

  -- The departure row lock serializes even requests using different client keys.
  if exists (
    select 1 from public.transport_bookings b
    where b.departure_id = p_departure_id and b.passenger_user_id = auth.uid()
      and b.pickup_stop_index = p_pickup_stop_index and b.dropoff_stop_index = p_dropoff_stop_index
      and (b.status = 'confirmed' or (b.status = 'pending_payment' and b.hold_expires_at > v_now))
  ) then
    raise exception 'An active reservation exists for this journey.' using errcode = '23505';
  end if;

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

create or replace function public.create_subscription_transport_booking(
  p_idempotency_key text, p_departure_id uuid, p_pickup_stop_index integer,
  p_dropoff_stop_index integer, p_subscription_id uuid
)
returns table (
  booking_id uuid, booking_code text, status text, route_id uuid, route_name text,
  pickup text, dropoff text, travel_date date, departure_time time, departure_id uuid,
  vehicle text, driver text, fare numeric, created_at timestamptz, hold_expires_at timestamptz
)
language plpgsql security definer set search_path = '' as $$
declare
  v_booking record;
  v_saved public.transport_bookings%rowtype;
  v_subscription public.transport_subscriptions%rowtype;
  v_departure public.transport_departures%rowtype;
  v_direction text;
begin
  if auth.uid() is null or not public.current_account_can_create_bookings()
    or not public.current_user_has_role('passenger') then
    raise exception 'An eligible passenger account is required.' using errcode='42501';
  end if;
  select * into v_booking from public.create_transport_booking_hold(
    p_idempotency_key,p_departure_id,p_pickup_stop_index,p_dropoff_stop_index
  );
  select * into v_departure from public.transport_departures d where d.id=p_departure_id for update;
  select * into v_subscription from public.transport_subscriptions s
    where s.id=p_subscription_id and s.passenger_user_id=auth.uid() for update;
  if not found then raise exception 'An eligible subscription was not found.' using errcode='P0002'; end if;
  v_direction := case when v_departure.departure_time < time '12:00' then 'morning' else 'evening' end;
  if not exists(select 1 from public.transport_subscription_usages u where u.booking_id=v_booking.booking_id)
    and (v_subscription.route_id<>v_departure.route_id
    or v_subscription.pickup_stop_index<>p_pickup_stop_index
    or v_subscription.dropoff_stop_index<>p_dropoff_stop_index
    or v_departure.travel_date < v_subscription.starts_on
    or v_departure.travel_date > v_subscription.ends_on
    or not (v_departure.travel_date = any(v_subscription.service_dates))
    or (v_subscription.travel_direction not in ('both',v_direction))
    or v_subscription.journeys_used >= v_subscription.journeys_allowed
    or v_subscription.status not in ('active','scheduled')) then
    raise exception 'This subscription does not cover the selected route, stops, date, direction, or remaining journey.' using errcode='23514';
  end if;
  select b.* into strict v_saved from public.transport_bookings b
    where b.id=v_booking.booking_id and b.passenger_user_id=auth.uid() for update;
  if v_saved.subscription_id is null and (v_saved.status <> 'pending_payment'
    or v_saved.hold_expires_at <= clock_timestamp() or v_departure.status <> 'scheduled') then
    raise exception 'This reservation is no longer eligible.' using errcode='23514';
  end if;
  if v_saved.subscription_id is not null and v_saved.subscription_id<>p_subscription_id then
    raise exception 'This booking request was already linked to a different payment method.' using errcode='23505';
  end if;
  if exists(select 1 from public.transport_payment_attempts a where a.booking_id=v_booking.booking_id) then
    raise exception 'A trip with an individual payment attempt cannot be converted to subscription travel.' using errcode='23505';
  end if;
  if not exists(select 1 from public.transport_subscription_usages u where u.booking_id=v_booking.booking_id) then
    update public.transport_bookings set status='confirmed',subscription_id=p_subscription_id where id=v_booking.booking_id;
    insert into public.transport_subscription_usages(booking_id,subscription_id,passenger_user_id,departure_id,travel_date,travel_direction)
      values(v_booking.booking_id,p_subscription_id,auth.uid(),p_departure_id,v_departure.travel_date,v_direction);
    update public.transport_subscriptions set journeys_used=journeys_used+1,
      status=case when starts_on<=current_date then 'active' else 'scheduled' end
      where id=p_subscription_id;
    perform public.write_audit_log('transport_subscription.journey_reserved',auth.uid(),
      jsonb_build_object('subscription_id',p_subscription_id,'booking_id',v_booking.booking_id,'departure_id',p_departure_id));
  end if;
  return query select b.id,b.booking_code,b.status,d.route_id,r.name,ps.stop_name,ds.stop_name,
    d.travel_date,d.departure_time,d.id,coalesce(veh.vehicle_type,da.vehicle_type),'Assigned driver'::text,b.fare,b.created_at,b.hold_expires_at
    from public.transport_bookings b
    join public.transport_departures d on d.id=b.departure_id
    join public.transport_routes r on r.id=d.route_id
    left join public.vehicles veh on veh.id=d.vehicle_id
    left join public.driver_applications da on da.id=d.driver_application_id
    join public.transport_route_stops ps on ps.route_id=d.route_id and ps.stop_index=b.pickup_stop_index
    join public.transport_route_stops ds on ds.route_id=d.route_id and ds.stop_index=b.dropoff_stop_index
    where b.id=v_booking.booking_id;
end; $$;

create or replace function public.confirm_transport_booking_payment(
  p_provider_reference text,
  p_provider_transaction_id text,
  p_amount_minor bigint,
  p_currency text,
  p_provider_domain text,
  p_provider_says_success boolean
)
returns table (payment_status text, booking_status text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt public.transport_payment_attempts%rowtype;
  v_booking public.transport_bookings%rowtype;
  v_now timestamptz;
  v_valid boolean;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Trusted payment service required.' using errcode = '42501';
  end if;
  -- Use departure, booking, attempt lock order. Never use a pre-lock timestamp.
  perform 1 from public.transport_departures d
    join public.transport_bookings b on b.departure_id=d.id
    join public.transport_payment_attempts a on a.booking_id=b.id
    where a.provider_reference=p_provider_reference for update of d;
  select b.* into strict v_booking from public.transport_bookings b
    join public.transport_payment_attempts a on a.booking_id=b.id
    where a.provider_reference=p_provider_reference for update of b;
  select * into v_attempt from public.transport_payment_attempts a
  where a.provider_reference = p_provider_reference for update;
  if not found then raise exception 'Payment reference not found.' using errcode = 'P0002'; end if;
  v_now := clock_timestamp();

  if v_attempt.status in ('succeeded', 'succeeded_unapplied', 'review_required') then
    payment_status := v_attempt.status; booking_status := v_booking.status; return next; return;
  end if;
  if not coalesce(p_provider_says_success, false) then
    payment_status := v_attempt.status; booking_status := v_booking.status; return next; return;
  end if;

  -- Domain is derived from an independently verified Paystack transaction.
  -- The Edge Function verifies it with the configured test/live server key.
  v_valid := v_attempt.passenger_user_id = v_booking.passenger_user_id
    and v_attempt.amount_minor = round(v_booking.fare * 100)::bigint
    and v_attempt.currency = 'GHS'
    and p_amount_minor = v_attempt.amount_minor
    and upper(coalesce(p_currency, '')) = v_attempt.currency
    and nullif(btrim(p_provider_transaction_id), '') is not null
    and p_provider_domain in ('test', 'live');
  if v_valid is not true then
    update public.transport_payment_attempts
    set status = 'review_required', provider_transaction_id = p_provider_transaction_id,
        provider_domain = p_provider_domain, verified_at = v_now,
        failure_code = 'verified_payment_details_mismatch'
    where id = v_attempt.id;
    payment_status := 'review_required'; booking_status := v_booking.status; return next; return;
  end if;


  if v_booking.status = 'pending_payment' and v_booking.hold_expires_at > v_now
     and exists (select 1 from public.transport_departures d
       where d.id = v_booking.departure_id and d.status = 'scheduled') then
    update public.transport_bookings set status = 'confirmed', confirmed_at = v_now where id = v_booking.id;
    update public.transport_payment_attempts
    set status = 'succeeded', provider_transaction_id = p_provider_transaction_id,
        provider_domain = p_provider_domain, verified_at = v_now, failure_code = null
    where id = v_attempt.id;
    payment_status := 'succeeded'; booking_status := 'confirmed';
  else
    update public.transport_payment_attempts
    set status = 'succeeded_unapplied', provider_transaction_id = p_provider_transaction_id,
        provider_domain = p_provider_domain, verified_at = v_now,
        failure_code = 'payment_received_after_booking_hold_expired'
    where id = v_attempt.id;
    payment_status := 'succeeded_unapplied'; booking_status := v_booking.status;
  end if;
  return next;
end;
$$;

create or replace function public.get_my_transport_boarding_token(p_booking_id uuid)
returns text language plpgsql stable security definer set search_path = '' as $$
declare v_token text;
begin
  if auth.uid() is null or not public.current_user_has_role('passenger') then
    raise exception 'Passenger authentication is required.' using errcode = '42501';
  end if;
  select b.boarding_token into v_token from public.transport_bookings b
  where b.id = p_booking_id and b.passenger_user_id = auth.uid() and b.status = 'confirmed'
    and b.journey_status = 'not_boarded'
    and exists (select 1 from public.transport_departures d where d.id=b.departure_id
      and d.status in ('scheduled','boarding') and d.travel_date >= (now() at time zone 'Africa/Accra')::date)
    and (exists (select 1 from public.transport_payment_attempts a where a.booking_id = b.id and a.status = 'succeeded')
      or exists (select 1 from public.transport_subscription_usages u where u.booking_id = b.id and u.subscription_id = b.subscription_id));
  if v_token is null then raise exception 'A confirmed, paid boarding pass was not found.' using errcode = 'P0002'; end if;
  return v_token;
end;
$$;

create or replace function public.get_my_transport_boarding_qr_token(p_booking_id uuid)
returns text language plpgsql stable security definer set search_path = '' as $$
declare v_token text;
begin
  if auth.uid() is null or not public.current_user_has_role('passenger') then
    raise exception 'Passenger authentication is required.' using errcode = '42501';
  end if;
  select b.boarding_qr_token into v_token from public.transport_bookings b
  where b.id = p_booking_id and b.passenger_user_id = auth.uid() and b.status = 'confirmed'
    and b.journey_status = 'not_boarded'
    and exists (select 1 from public.transport_departures d where d.id=b.departure_id
      and d.status in ('scheduled','boarding') and d.travel_date >= (now() at time zone 'Africa/Accra')::date)
    and (exists (select 1 from public.transport_payment_attempts a where a.booking_id = b.id and a.status = 'succeeded')
      or exists (select 1 from public.transport_subscription_usages u where u.booking_id = b.id and u.subscription_id = b.subscription_id));
  if v_token is null then raise exception 'A confirmed, paid boarding pass was not found.' using errcode = 'P0002'; end if;
  return 'QR:' || v_token;
end;
$$;

revoke all on function public.create_transport_booking_hold(text,uuid,integer,integer) from public,anon;
grant execute on function public.create_transport_booking_hold(text,uuid,integer,integer) to authenticated;

revoke all on function public.create_subscription_transport_booking(text,uuid,integer,integer,uuid) from public,anon;
grant execute on function public.create_subscription_transport_booking(text,uuid,integer,integer,uuid) to authenticated;

revoke all on function public.get_my_transport_boarding_token(uuid) from public,anon;
grant execute on function public.get_my_transport_boarding_token(uuid) to authenticated;

revoke all on function public.get_my_transport_boarding_qr_token(uuid) from public,anon;
grant execute on function public.get_my_transport_boarding_qr_token(uuid) to authenticated;

revoke all on function public.confirm_transport_booking_payment(text,text,bigint,text,text,boolean) from public,anon,authenticated;
grant execute on function public.confirm_transport_booking_payment(text,text,bigint,text,text,boolean) to service_role;
notify pgrst,'reload schema';
commit;
begin;

create table public.transport_subscriptions (
  id uuid primary key default gen_random_uuid(),
  passenger_user_id uuid not null references auth.users(id) on delete restrict,
  idempotency_key text not null check (length(btrim(idempotency_key)) between 16 and 120),
  route_id uuid not null references public.transport_routes(id) on delete restrict,
  pickup_stop_index integer not null,
  dropoff_stop_index integer not null,
  package_period text not null check (package_period in ('daily','weekly','monthly','weekend')),
  travel_direction text not null check (travel_direction in ('morning','evening','both')),
  starts_on date not null,
  ends_on date not null,
  service_dates date[] not null check (cardinality(service_dates) > 0),
  weekend_dates date[] not null default '{}',
  journeys_allowed integer not null check (journeys_allowed > 0),
  journeys_used integer not null default 0 check (journeys_used >= 0 and journeys_used <= journeys_allowed),
  total_fare numeric(10,2) not null check (total_fare > 0),
  total_paid numeric(10,2) not null default 0 check (total_paid >= 0),
  status text not null default 'pending_payment'
    check (status in ('pending_payment','active','scheduled','expired','cancelled')),
  hold_expires_at timestamptz not null default (now() + interval '20 minutes'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (passenger_user_id, idempotency_key),
  check (pickup_stop_index >= 0 and dropoff_stop_index > pickup_stop_index),
  check (ends_on >= starts_on)
);

create index transport_subscriptions_passenger_status_idx
  on public.transport_subscriptions(passenger_user_id, status, starts_on desc);
create trigger transport_subscriptions_set_updated_at
before update on public.transport_subscriptions
for each row execute function public.set_updated_at();
alter table public.transport_subscriptions enable row level security;
revoke all on public.transport_subscriptions from public, anon, authenticated;
grant select on public.transport_subscriptions to service_role;

create table public.transport_subscription_payment_attempts (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null unique references public.transport_subscriptions(id) on delete restrict,
  passenger_user_id uuid not null references auth.users(id) on delete restrict,
  provider text not null default 'paystack' check (provider = 'paystack'),
  provider_reference text not null unique,
  status text not null default 'initializing'
    check (status in ('initializing','checkout_ready','succeeded','failed','succeeded_unapplied','review_required')),
  amount_minor bigint not null check (amount_minor > 0),
  currency text not null default 'GHS' check (currency = 'GHS'),
  authorization_url text check (authorization_url is null or authorization_url like 'https://checkout.paystack.com/%'),
  provider_transaction_id text unique,
  provider_domain text check (provider_domain is null or provider_domain in ('test','live')),
  failure_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'checkout_ready' or authorization_url is not null)
);
create trigger transport_subscription_payment_attempts_set_updated_at
before update on public.transport_subscription_payment_attempts
for each row execute function public.set_updated_at();
alter table public.transport_subscription_payment_attempts enable row level security;
revoke all on public.transport_subscription_payment_attempts from public, anon, authenticated;
grant select on public.transport_subscription_payment_attempts to service_role;

alter table public.transport_bookings
  add column subscription_id uuid references public.transport_subscriptions(id) on delete restrict;
create index transport_bookings_subscription_idx
  on public.transport_bookings(subscription_id) where subscription_id is not null;

create table public.transport_subscription_usages (
  booking_id uuid primary key references public.transport_bookings(id) on delete restrict,
  subscription_id uuid not null references public.transport_subscriptions(id) on delete restrict,
  passenger_user_id uuid not null references auth.users(id) on delete restrict,
  departure_id uuid not null references public.transport_departures(id) on delete restrict,
  travel_date date not null,
  travel_direction text not null check (travel_direction in ('morning','evening')),
  used_at timestamptz not null default now()
);
create unique index transport_subscription_one_journey_per_direction_idx
  on public.transport_subscription_usages(subscription_id,travel_date,travel_direction);
alter table public.transport_subscription_usages enable row level security;
revoke all on public.transport_subscription_usages from public, anon, authenticated;
grant select on public.transport_subscription_usages to service_role;

create function public.create_subscription_transport_booking(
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
  select * into v_booking from public.transport_bookings b where b.id=v_booking.booking_id for update;
  if v_booking.subscription_id is not null and v_booking.subscription_id<>p_subscription_id then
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
    d.travel_date,d.departure_time,d.id,veh.vehicle_type,'Assigned driver'::text,b.fare,b.created_at,b.hold_expires_at
    from public.transport_bookings b
    join public.transport_departures d on d.id=b.departure_id
    join public.transport_routes r on r.id=d.route_id
    join public.vehicles veh on veh.id=d.vehicle_id
    join public.transport_route_stops ps on ps.route_id=d.route_id and ps.stop_index=b.pickup_stop_index
    join public.transport_route_stops ds on ds.route_id=d.route_id and ds.stop_index=b.dropoff_stop_index
    where b.id=v_booking.booking_id;
end; $$;

create function public.calculate_transport_subscription_schedule(
  p_period text, p_start_date date, p_weekend_dates date[]
)
returns table (starts_on date, ends_on date, service_dates date[])
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_end date;
  v_dates date[];
begin
  if p_start_date is null or p_start_date < current_date then
    raise exception 'Subscription start date cannot be in the past.' using errcode = '22023';
  end if;
  if p_period = 'daily' then
    starts_on := p_start_date; ends_on := p_start_date; service_dates := array[p_start_date]; return next; return;
  elsif p_period = 'weekly' then
    select array_agg(d::date order by d) into v_dates from (
      select d from generate_series(p_start_date, p_start_date + 20, interval '1 day') d
      where extract(isodow from d) between 1 and 5 order by d limit 5
    ) days;
    starts_on := p_start_date; ends_on := v_dates[cardinality(v_dates)]; service_dates := v_dates; return next; return;
  elsif p_period = 'monthly' then
    v_end := (p_start_date + interval '1 month')::date - 1;
    select array_agg(d::date order by d) into v_dates from generate_series(p_start_date, v_end, interval '1 day') d
      where extract(isodow from d) between 1 and 5;
    starts_on := p_start_date; ends_on := v_end; service_dates := v_dates; return next; return;
  elsif p_period = 'weekend' then
    if coalesce(cardinality(p_weekend_dates), 0) = 0
      or cardinality(p_weekend_dates) <> (select count(distinct d) from unnest(p_weekend_dates) d)
      or exists (select 1 from unnest(p_weekend_dates) d where d < current_date or d < p_start_date or extract(isodow from d) not in (6,7)) then
      raise exception 'Choose unique future Saturday or Sunday package dates.' using errcode = '22023';
    end if;
    select array_agg(d order by d), min(d), max(d) into v_dates, starts_on, ends_on from unnest(p_weekend_dates) d;
    service_dates := v_dates; return next; return;
  end if;
  raise exception 'Subscription package period is invalid.' using errcode = '22023';
end;
$$;

create function public.create_transport_subscription_hold(
  p_idempotency_key text, p_route_id uuid, p_pickup_stop_index integer,
  p_dropoff_stop_index integer, p_period text, p_direction text,
  p_start_date date, p_weekend_dates date[] default '{}'
)
returns table (subscription_id uuid, total_fare numeric, journey_fare numeric, journeys_allowed integer,
  package_starts_on date, package_ends_on date, package_service_dates date[], hold_expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_existing public.transport_subscriptions%rowtype;
  v_schedule record;
  v_route_fare numeric;
  v_service_days integer;
  v_journeys integer;
  v_total numeric;
begin
  if v_user_id is null or not public.current_user_has_role('passenger') then
    raise exception 'A passenger account is required.' using errcode = '42501';
  end if;
  if not public.current_account_can_create_subscriptions() then
    raise exception 'Identity verification is required before buying a subscription.' using errcode = '42501';
  end if;
  if p_idempotency_key !~ '^[A-Za-z0-9:_-]{16,120}$'
    or p_pickup_stop_index < 0 or p_dropoff_stop_index <= p_pickup_stop_index
    or p_direction not in ('morning','evening','both') then
    raise exception 'Subscription request is invalid.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user_id::text || ':' || p_idempotency_key, 0));
  select * into v_existing from public.transport_subscriptions s
  where s.passenger_user_id = v_user_id and s.idempotency_key = p_idempotency_key;
  if found then
    if v_existing.route_id <> p_route_id or v_existing.pickup_stop_index <> p_pickup_stop_index
      or v_existing.dropoff_stop_index <> p_dropoff_stop_index or v_existing.package_period <> p_period
      or v_existing.travel_direction <> p_direction or v_existing.starts_on <> p_start_date
      or v_existing.weekend_dates <> coalesce(p_weekend_dates,'{}') then
      raise exception 'This idempotency key was already used for different package details.' using errcode = '23505';
    end if;
    subscription_id := v_existing.id; total_fare := v_existing.total_fare;
    journey_fare := v_existing.total_fare / v_existing.journeys_allowed;
    journeys_allowed := v_existing.journeys_allowed; package_starts_on := v_existing.starts_on;
    package_ends_on := v_existing.ends_on; package_service_dates := v_existing.service_dates;
    hold_expires_at := v_existing.hold_expires_at; return next; return;
  end if;
  select r.full_route_fare into v_route_fare from public.transport_routes r
  where r.id = p_route_id and r.status = 'published' and r.full_route_fare > 0;
  if not found then raise exception 'Choose a published route with an approved standard fare.' using errcode = '23514'; end if;
  if not exists (select 1 from public.transport_route_stops s where s.route_id = p_route_id and s.stop_index = p_pickup_stop_index)
     or not exists (select 1 from public.transport_route_stops s where s.route_id = p_route_id and s.stop_index = p_dropoff_stop_index) then
    raise exception 'Choose valid pickup and destination stops on the selected route.' using errcode = '22023';
  end if;
  select * into v_schedule from public.calculate_transport_subscription_schedule(p_period, p_start_date, p_weekend_dates);
  v_service_days := cardinality(v_schedule.service_dates);
  v_journeys := v_service_days * case when p_direction = 'both' then 2 else 1 end;
  v_total := round(v_route_fare * v_journeys, 2);
  insert into public.transport_subscriptions (
    passenger_user_id,idempotency_key,route_id,pickup_stop_index,dropoff_stop_index,package_period,
    travel_direction,starts_on,ends_on,service_dates,weekend_dates,journeys_allowed,total_fare,status
  ) values (
    v_user_id,p_idempotency_key,p_route_id,p_pickup_stop_index,p_dropoff_stop_index,p_period,
    p_direction,v_schedule.starts_on,v_schedule.ends_on,v_schedule.service_dates,
    coalesce(p_weekend_dates,'{}'),v_journeys,v_total,'pending_payment'
  ) returning id into subscription_id;
  total_fare := v_total; journey_fare := v_route_fare; journeys_allowed := v_journeys;
  package_starts_on := v_schedule.starts_on; package_ends_on := v_schedule.ends_on;
  package_service_dates := v_schedule.service_dates;
  select s.hold_expires_at into hold_expires_at from public.transport_subscriptions s where s.id = subscription_id;
  return next;
end;
$$;

create function public.reserve_transport_subscription_payment(p_passenger_user_id uuid,p_subscription_id uuid,p_provider_reference text)
returns table(attempt_id uuid,provider_reference text,attempt_status text,amount_minor bigint,currency text,authorization_url text)
language plpgsql security definer set search_path = '' as $$
declare v_subscription public.transport_subscriptions%rowtype; v_attempt public.transport_subscription_payment_attempts%rowtype;
begin
  if auth.role() <> 'service_role' then raise exception 'Trusted payment service required.' using errcode = '42501'; end if;
  select * into v_subscription from public.transport_subscriptions s where s.id=p_subscription_id and s.passenger_user_id=p_passenger_user_id for update;
  if not found or v_subscription.status <> 'pending_payment' or v_subscription.hold_expires_at <= now() then
    raise exception 'Subscription purchase is missing, expired, or no longer payable.' using errcode = '23514';
  end if;
  select * into v_attempt from public.transport_subscription_payment_attempts a where a.subscription_id=p_subscription_id for update;
  if found then
    attempt_id:=v_attempt.id;provider_reference:=v_attempt.provider_reference;attempt_status:=v_attempt.status;
    amount_minor:=v_attempt.amount_minor;currency:=v_attempt.currency;authorization_url:=v_attempt.authorization_url;return next;return;
  end if;
  insert into public.transport_subscription_payment_attempts(subscription_id,passenger_user_id,provider_reference,amount_minor)
  values(p_subscription_id,p_passenger_user_id,p_provider_reference,round(v_subscription.total_fare*100)::bigint) returning * into v_attempt;
  attempt_id:=v_attempt.id;provider_reference:=v_attempt.provider_reference;attempt_status:=v_attempt.status;
  amount_minor:=v_attempt.amount_minor;currency:=v_attempt.currency;authorization_url:=v_attempt.authorization_url;return next;
end; $$;

create function public.set_transport_subscription_checkout(p_provider_reference text,p_authorization_url text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.role()<>'service_role' or p_authorization_url !~ '^https://checkout\.paystack\.com/' then raise exception 'Trusted payment service and checkout URL are required.' using errcode='42501'; end if;
  update public.transport_subscription_payment_attempts set authorization_url=p_authorization_url,status='checkout_ready'
  where provider_reference=p_provider_reference and status='initializing';
  if not found then raise exception 'Subscription payment attempt is not initializable.' using errcode='23514'; end if;
end; $$;

create function public.confirm_transport_subscription_payment(
  p_provider_reference text,p_provider_transaction_id text,p_amount_minor bigint,
  p_currency text,p_provider_domain text,p_provider_says_success boolean
)
returns table(payment_status text,subscription_status text)
language plpgsql security definer set search_path = '' as $$
declare v_attempt public.transport_subscription_payment_attempts%rowtype; v_subscription public.transport_subscriptions%rowtype;
begin
  if auth.role()<>'service_role' then raise exception 'Trusted payment service required.' using errcode='42501'; end if;
  select * into v_attempt from public.transport_subscription_payment_attempts a where a.provider_reference=p_provider_reference for update;
  if not found then raise exception 'Subscription payment reference not found.' using errcode='P0002'; end if;
  select * into v_subscription from public.transport_subscriptions s where s.id=v_attempt.subscription_id for update;
  if v_attempt.status in ('succeeded','succeeded_unapplied','review_required') then payment_status:=v_attempt.status;subscription_status:=v_subscription.status;return next;return;end if;
  if not coalesce(p_provider_says_success,false) then
    update public.transport_subscription_payment_attempts
      set status='failed',failure_code='provider_transaction_not_successful'
      where id=v_attempt.id and status in ('initializing','checkout_ready');
    payment_status:='failed';subscription_status:=v_subscription.status;return next;return;
  end if;
  if p_amount_minor<>v_attempt.amount_minor or upper(coalesce(p_currency,''))<>'GHS'
    or nullif(btrim(p_provider_transaction_id),'') is null or coalesce(p_provider_domain,'') not in ('test','live') then
    update public.transport_subscription_payment_attempts set status='review_required',failure_code='verified_payment_details_mismatch',provider_transaction_id=p_provider_transaction_id,provider_domain=p_provider_domain where id=v_attempt.id;
    payment_status:='review_required';subscription_status:=v_subscription.status;return next;return;
  end if;
  if v_attempt.status='failed' then
    update public.transport_subscription_payment_attempts set status='succeeded_unapplied',provider_transaction_id=p_provider_transaction_id,provider_domain=p_provider_domain,failure_code='payment_received_after_failed_attempt' where id=v_attempt.id;
    payment_status:='succeeded_unapplied';subscription_status:=v_subscription.status;
  elsif v_subscription.status='pending_payment' and v_subscription.hold_expires_at>now() then
    update public.transport_subscriptions set status=case when starts_on<=current_date then 'active' else 'scheduled' end,total_paid=total_fare where id=v_subscription.id;
    update public.transport_subscription_payment_attempts set status='succeeded',provider_transaction_id=p_provider_transaction_id,provider_domain=p_provider_domain where id=v_attempt.id;
    payment_status:='succeeded';subscription_status:=case when v_subscription.starts_on<=current_date then 'active' else 'scheduled' end;
  else
    update public.transport_subscription_payment_attempts set status='succeeded_unapplied',provider_transaction_id=p_provider_transaction_id,provider_domain=p_provider_domain,failure_code='payment_received_after_subscription_hold_expired' where id=v_attempt.id;
    payment_status:='succeeded_unapplied';subscription_status:=v_subscription.status;
  end if;
  return next;
end; $$;

create function public.list_my_transport_subscription_snapshot()
returns table(subscription_id uuid,route_id uuid,pickup_stop_index integer,dropoff_stop_index integer,package_period text,travel_direction text,
  starts_on date,ends_on date,service_dates date[],weekend_dates date[],total_paid numeric,journeys_used integer,journeys_allowed integer,used_journey_ids text[],status text,
  renewal_id uuid,renewal_route_id uuid,renewal_pickup integer,renewal_dropoff integer,renewal_period text,renewal_direction text,
  renewal_starts_on date,renewal_ends_on date,renewal_dates date[],renewal_weekend_dates date[],renewal_paid numeric,renewal_used_journey_ids text[],renewal_status text)
language sql stable security definer set search_path = '' as $$
  select s.id,s.route_id,s.pickup_stop_index,s.dropoff_stop_index,s.package_period,s.travel_direction,s.starts_on,s.ends_on,s.service_dates,s.weekend_dates,
    s.total_paid,s.journeys_used,s.journeys_allowed,
    coalesce((select array_agg(u.travel_date::text||':'||u.travel_direction order by u.travel_date,u.travel_direction)
      from public.transport_subscription_usages u where u.subscription_id=s.id),'{}'),s.status,
    r.id,r.route_id,r.pickup_stop_index,r.dropoff_stop_index,r.package_period,r.travel_direction,r.starts_on,r.ends_on,r.service_dates,r.weekend_dates,r.total_paid,
    coalesce((select array_agg(u.travel_date::text||':'||u.travel_direction order by u.travel_date,u.travel_direction)
      from public.transport_subscription_usages u where u.subscription_id=r.id),'{}'),r.status
  from (select * from public.transport_subscriptions x where x.passenger_user_id=auth.uid() and x.status in ('active','scheduled') and x.ends_on>=current_date
    order by (x.status='active') desc,x.starts_on desc limit 1) s
  left join lateral (select * from public.transport_subscriptions y where y.passenger_user_id=auth.uid() and y.status='scheduled' and y.ends_on>=current_date and y.id<>s.id order by y.starts_on limit 1) r on true;
$$;

create function public.list_my_transport_subscription_payments()
returns table(payment_id uuid,created_at timestamptz,amount numeric,status text,provider_reference text)
language sql stable security definer set search_path = '' as $$
  select a.id,a.created_at,a.amount_minor::numeric/100,a.status,a.provider_reference
  from public.transport_subscription_payment_attempts a where a.passenger_user_id=auth.uid() order by a.created_at desc limit 50;
$$;

create function public.admin_transport_subscription_dashboard_summary()
returns table(active_or_scheduled bigint,pending_payment bigint,verified_payment_count bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.current_user_has_permission('subscriptions.read') then
    raise exception 'You are not authorized to view subscription metrics.' using errcode='42501';
  end if;
  return query
  select count(*) filter (where s.status in ('active','scheduled')),
    count(*) filter (where s.status='pending_payment'),
    (select count(*) from public.transport_subscription_payment_attempts a where a.status='succeeded')
  from public.transport_subscriptions s;
end; $$;

revoke all on function public.calculate_transport_subscription_schedule(text,date,date[]) from public,anon,authenticated;
revoke all on function public.create_transport_subscription_hold(text,uuid,integer,integer,text,text,date,date[]) from public,anon;
revoke all on function public.create_subscription_transport_booking(text,uuid,integer,integer,uuid) from public,anon;
revoke all on function public.reserve_transport_subscription_payment(uuid,uuid,text) from public,anon,authenticated;
revoke all on function public.set_transport_subscription_checkout(text,text) from public,anon,authenticated;
revoke all on function public.confirm_transport_subscription_payment(text,text,bigint,text,text,boolean) from public,anon,authenticated;
revoke all on function public.list_my_transport_subscription_snapshot() from public,anon;
revoke all on function public.list_my_transport_subscription_payments() from public,anon;
revoke all on function public.admin_transport_subscription_dashboard_summary() from public,anon;
grant execute on function public.create_transport_subscription_hold(text,uuid,integer,integer,text,text,date,date[]) to authenticated;
grant execute on function public.create_subscription_transport_booking(text,uuid,integer,integer,uuid) to authenticated;
grant execute on function public.reserve_transport_subscription_payment(uuid,uuid,text) to service_role;
grant execute on function public.set_transport_subscription_checkout(text,text) to service_role;
grant execute on function public.confirm_transport_subscription_payment(text,text,bigint,text,text,boolean) to service_role;
grant execute on function public.list_my_transport_subscription_snapshot() to authenticated;
grant execute on function public.list_my_transport_subscription_payments() to authenticated;
grant execute on function public.admin_transport_subscription_dashboard_summary() to authenticated;

do $$
declare
  v_definition text;
  v_original text;
  v_updated text;
begin
  v_definition := pg_get_functiondef('public.verify_transport_boarding_token(uuid,text)'::regprocedure);
  v_original := $old$  select a.status into v_payment_status
  from public.transport_payment_attempts a where a.booking_id = v_booking.id;$old$;
  v_updated := $new$  select a.status into v_payment_status
  from public.transport_payment_attempts a where a.booking_id = v_booking.id;
  if v_booking.subscription_id is not null and exists (
    select 1 from public.transport_subscription_usages u
    where u.booking_id = v_booking.id and u.subscription_id = v_booking.subscription_id
  ) then v_payment_status := 'succeeded'; end if;$new$;
  if position(v_original in v_definition) = 0 then raise exception 'Could not apply subscription boarding verification update.'; end if;
  execute replace(v_definition, v_original, v_updated);

  v_definition := pg_get_functiondef('public.confirm_transport_boarding(uuid,text)'::regprocedure);
  v_original := $old$  if not exists (
    select 1 from public.transport_payment_attempts a
    where a.booking_id = v_booking.id and a.status = 'succeeded'
  ) then
    raise exception 'Payment is not verified for this booking.' using errcode = '23514';
  end if;$old$;
  v_updated := $new$  if not exists (
    select 1 from public.transport_subscription_usages u
    where u.booking_id = v_booking.id and u.subscription_id = v_booking.subscription_id
  ) and not exists (
    select 1 from public.transport_payment_attempts a
    where a.booking_id = v_booking.id and a.status = 'succeeded'
  ) then
    raise exception 'Payment or subscription entitlement is not verified for this booking.' using errcode = '23514';
  end if;$new$;
  if position(v_original in v_definition) = 0 then raise exception 'Could not apply subscription boarding confirmation update.'; end if;
  execute replace(v_definition, v_original, v_updated);
end;
$$;

commit;

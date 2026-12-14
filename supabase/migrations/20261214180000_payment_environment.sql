begin;
-- One environment per database. Default off. Set only during reviewed installation.
create table public.transport_payment_config (
 singleton boolean primary key default true check (singleton),
 environment text not null check (environment in ('disabled','test','live'))
);
alter table public.transport_payment_config enable row level security;
revoke all on public.transport_payment_config from public, anon, authenticated;
insert into public.transport_payment_config(environment) values ('disabled');

create function public.transport_payment_environment() returns text
language sql stable security definer set search_path='' as $$
 select case when environment='live' and (
    to_regprocedure('public.get_transport_boarding_verification_status(uuid)') is null
    or not exists(select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
      where n.nspname='private' and p.proname='transport_boarding_attempt_gate')
    or not exists(select 1 from pg_catalog.pg_attribute where attrelid='public.transport_bookings'::regclass
      and attname='boarding_qr_token' and not attisdropped)
  ) then 'disabled' else environment end from public.transport_payment_config where singleton
$$;
revoke all on function public.transport_payment_environment() from public,anon,authenticated;
grant execute on function public.transport_payment_environment() to service_role;

create function public.guard_payment_environment() returns trigger
language plpgsql security definer set search_path='' as $$
declare mode text := public.transport_payment_environment();
begin
 if mode is null or mode='disabled' then raise exception 'Payment environment unavailable'; end if;
 if tg_op='INSERT' then
   if new.provider_reference !~ ('^SS-' || case when tg_table_name='transport_payment_attempts' then '' else 'SUB-' end || '(mobile-)?' || mode || '-[0-9a-f-]{36}$') then
     raise exception 'Invalid payment environment';
   end if;
   new.payment_environment := mode;
 elsif old.payment_environment is distinct from mode or new.payment_environment is distinct from old.payment_environment
   or new.provider_reference is distinct from old.provider_reference then
   raise exception 'Isolated payment attempt';
 end if;
 if (new.provider_domain is not null or new.status in ('succeeded','succeeded_unapplied','review_required'))
    and new.provider_domain is distinct from mode then raise exception 'Payment domain mismatch'; end if;
 return new;
end; $$;
revoke all on function public.guard_payment_environment() from public,anon,authenticated;

alter table public.transport_payment_attempts add column payment_environment text check(payment_environment in ('live','test')), add column payment_method text, add column verified_amount_minor bigint, add column verified_currency text;
update public.transport_payment_attempts set payment_environment=provider_domain where provider_domain in ('live','test');
create trigger guard_environment before insert or update on public.transport_payment_attempts
for each row execute function public.guard_payment_environment();

alter table public.transport_subscription_payment_attempts add column paid_verified_at timestamptz, add column payment_environment text check(payment_environment in ('live','test')), add column payment_method text, add column verified_amount_minor bigint, add column verified_currency text;
update public.transport_subscription_payment_attempts set paid_verified_at=updated_at, payment_environment=provider_domain where provider_domain in ('live','test');
create trigger guard_environment before insert or update on public.transport_subscription_payment_attempts
for each row execute function public.guard_payment_environment();

-- Verification writes only supplemental evidence after the confirmation RPC.
grant update(payment_method,verified_amount_minor,verified_currency)
  on public.transport_payment_attempts,public.transport_subscription_payment_attempts to service_role;

create function public.guard_transport_entitlement() returns trigger
language plpgsql security definer set search_path='' as $$
declare mode text := public.transport_payment_environment();
begin
 if new.subscription_id is not null then
   if exists(select 1 from public.transport_subscription_payment_attempts a where a.subscription_id=new.subscription_id
     and a.passenger_user_id=new.passenger_user_id and a.status='succeeded' and a.provider_domain=mode and a.payment_environment=mode) then return new; end if;
 elsif tg_table_name='transport_bookings' then
   if exists(select 1 from public.transport_payment_attempts a where a.booking_id=new.id and a.passenger_user_id=new.passenger_user_id
     and a.status='succeeded' and a.provider_domain=mode and a.payment_environment=mode) then return new; end if;
 end if;
 raise exception 'Verified payment required for this environment';
end; $$;
revoke all on function public.guard_transport_entitlement() from public,anon,authenticated;
-- Serialize competing checkouts for the same passenger. Renewals must start after existing coverage.
create function public.prevent_overlapping_plan_checkout() returns trigger
language plpgsql security definer set search_path='' as $$
declare plan public.transport_subscriptions%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('plan:'||new.passenger_user_id::text, 0));
  select * into strict plan from public.transport_subscriptions s
    where s.id=new.subscription_id and s.passenger_user_id=new.passenger_user_id;
  if exists(select 1 from public.transport_subscriptions s
    where s.passenger_user_id=plan.passenger_user_id and s.id<>plan.id
    and s.starts_on<=plan.ends_on and plan.starts_on<=s.ends_on
    and (s.status in ('active','scheduled') or (s.status='pending_payment' and s.hold_expires_at>clock_timestamp()
      and exists(select 1 from public.transport_subscription_payment_attempts a where a.subscription_id=s.id and a.status<>'failed'))))
  then raise exception 'Check existing plan payments before buying overlapping coverage'; end if;
  return new;
end; $$;
revoke all on function public.prevent_overlapping_plan_checkout() from public,anon,authenticated;
create trigger guard_plan_checkout before insert on public.transport_subscription_payment_attempts
for each row execute function public.prevent_overlapping_plan_checkout();

create trigger guard_plan_use before insert on public.transport_subscription_usages
for each row execute function public.guard_transport_entitlement();
create trigger guard_paid_boarding before update of journey_status on public.transport_bookings
for each row when (old.journey_status='not_boarded' and new.journey_status='boarded')
execute function public.guard_transport_entitlement();

create or replace function public.confirm_transport_subscription_payment(
  p_provider_reference text,p_provider_transaction_id text,p_amount_minor bigint,
  p_currency text,p_provider_domain text,p_provider_says_success boolean
)
returns table(payment_status text,subscription_status text)
language plpgsql security definer set search_path = '' as $$
declare v_attempt public.transport_subscription_payment_attempts%rowtype; v_subscription public.transport_subscriptions%rowtype;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Trusted payment service required.' using errcode='42501'; end if;
  select * into v_attempt from public.transport_subscription_payment_attempts a where a.provider_reference=p_provider_reference;
  if not found then raise exception 'Subscription payment reference not found.' using errcode='P0002'; end if;
  select * into v_subscription from public.transport_subscriptions s where s.id=v_attempt.subscription_id for update;
  select * into strict v_attempt from public.transport_subscription_payment_attempts a where a.provider_reference=p_provider_reference for update;
  if v_attempt.payment_environment is distinct from public.transport_payment_environment() or p_provider_domain is distinct from v_attempt.payment_environment then raise exception 'Invalid payment environment'; end if;
  if v_attempt.status in ('succeeded','succeeded_unapplied','review_required') then payment_status:=v_attempt.status;subscription_status:=v_subscription.status;return next;return;end if;
  if not coalesce(p_provider_says_success,false) then
    update public.transport_subscription_payment_attempts
      set status='failed',failure_code='provider_transaction_not_successful'
      where id=v_attempt.id and status in ('initializing','checkout_ready');
    payment_status:='failed';subscription_status:=v_subscription.status;return next;return;
  end if;
  if v_attempt.passenger_user_id is distinct from v_subscription.passenger_user_id
    or v_attempt.amount_minor is distinct from round(v_subscription.total_fare * 100)::bigint
    or p_amount_minor is distinct from v_attempt.amount_minor or upper(coalesce(p_currency,''))<>'GHS'
    or nullif(btrim(p_provider_transaction_id),'') is null or coalesce(p_provider_domain,'') not in ('test','live') then
    update public.transport_subscription_payment_attempts set status='review_required',failure_code='verified_payment_details_mismatch',provider_transaction_id=p_provider_transaction_id,provider_domain=p_provider_domain where id=v_attempt.id;
    payment_status:='review_required';subscription_status:=v_subscription.status;return next;return;
  end if;
  if v_attempt.status='failed' then
    update public.transport_subscription_payment_attempts set status='succeeded_unapplied',provider_transaction_id=p_provider_transaction_id,provider_domain=p_provider_domain,failure_code='payment_received_after_failed_attempt' where id=v_attempt.id;
    payment_status:='succeeded_unapplied';subscription_status:=v_subscription.status;
  elsif v_subscription.status='pending_payment' and v_subscription.hold_expires_at>clock_timestamp() then
    update public.transport_subscriptions set status=case when starts_on<=current_date then 'active' else 'scheduled' end,total_paid=total_fare where id=v_subscription.id;
    update public.transport_subscription_payment_attempts set status='succeeded',paid_verified_at=clock_timestamp(),provider_transaction_id=p_provider_transaction_id,provider_domain=p_provider_domain where id=v_attempt.id;
    payment_status:='succeeded';subscription_status:=case when v_subscription.starts_on<=current_date then 'active' else 'scheduled' end;
  else
    update public.transport_subscription_payment_attempts set status='succeeded_unapplied',provider_transaction_id=p_provider_transaction_id,provider_domain=p_provider_domain,failure_code='payment_received_after_subscription_hold_expired' where id=v_attempt.id;
    payment_status:='succeeded_unapplied';subscription_status:=v_subscription.status;
  end if;
  return next;
end; $$;
create or replace function public.admin_transport_payment_dashboard_summary()
returns table (
  total_attempts bigint,
  verified_count bigint,
  pending_count bigint,
  review_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required.' using errcode = '28000';
  end if;
  if not public.current_user_has_permission('subscriptions.read') then
    raise exception 'Payment summary access is not authorized.' using errcode = '42501';
  end if;

  return query
  select count(*)::bigint,
    count(*) filter (where a.status = 'succeeded')::bigint,
    count(*) filter (where a.status in ('initializing', 'checkout_ready'))::bigint,
    count(*) filter (where a.status in ('succeeded_unapplied', 'review_required'))::bigint
  from public.transport_payment_attempts a where a.payment_environment='live';
end;
$$;
create or replace function public.admin_transport_subscription_dashboard_summary()
returns table(active_or_scheduled bigint,pending_payment bigint,verified_payment_count bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.current_user_has_permission('subscriptions.read') then
    raise exception 'You are not authorized to view subscription metrics.' using errcode='42501';
  end if;
  return query
  select count(*) filter (where s.status in ('active','scheduled')),
    count(*) filter (where s.status='pending_payment'),
    (select count(*) from public.transport_subscription_payment_attempts a where a.status='succeeded' and a.provider_domain='live')
  from public.transport_subscriptions s where exists(select 1 from public.transport_subscription_payment_attempts a where a.subscription_id=s.id and a.payment_environment='live');
end; $$;
drop function public.list_my_transport_payment_history(integer);
create or replace function public.list_my_transport_payment_history(p_limit integer default 50)
returns table (
  payment_id uuid, payment_type text, transaction_reference text, booking_id uuid,
  booking_reference text, subscription_id uuid, amount_minor bigint, currency text,
  payment_status text, refund_status text, created_at timestamptz, payment_environment text, payment_method text
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.current_user_has_role('passenger') then
    raise exception 'Passenger authentication is required.' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'Payment history limit is invalid.' using errcode = '22023';
  end if;
  return query
  select x.payment_id, x.payment_type, x.transaction_reference, x.booking_id,
    x.booking_reference, x.subscription_id, x.amount_minor, x.currency,
    x.payment_status, x.refund_status, x.created_at, x.payment_environment, x.payment_method
  from (
    select p.id payment_id, 'trip'::text payment_type, p.provider_reference transaction_reference,
      b.id booking_id, b.booking_code booking_reference, b.subscription_id, p.amount_minor,
      p.currency, p.status payment_status,
      (select r.status from public.transport_refunds r where r.payment_attempt_id = p.id
        order by r.created_at desc limit 1) refund_status,
      coalesce(p.initialized_at, p.created_at) created_at, p.payment_environment, p.payment_method
    from public.transport_payment_attempts p
    join public.transport_bookings b on b.id = p.booking_id
    where p.passenger_user_id = auth.uid() and b.passenger_user_id = auth.uid()
    union all
    select p.id, 'subscription'::text, p.provider_reference, null::uuid, null::text,
      p.subscription_id, p.amount_minor, p.currency, p.status,
      (select r.status from public.transport_refunds r where r.subscription_payment_attempt_id = p.id
        order by r.created_at desc limit 1), p.created_at, p.payment_environment, p.payment_method
    from public.transport_subscription_payment_attempts p
    join public.transport_subscriptions s on s.id = p.subscription_id
    where p.passenger_user_id = auth.uid() and s.passenger_user_id = auth.uid()
  ) x order by x.created_at desc limit p_limit;
end;
$$;

revoke all on function public.list_my_transport_payment_history(integer) from public,anon;
grant execute on function public.list_my_transport_payment_history(integer) to authenticated;

create function public.admin_transport_payments(p_environment text default 'live', p_search text default '', p_offset integer default 0)
returns table(reference text, kind text, state text, channel text, amount_minor bigint, created_at timestamptz, received_minor bigint, received_currency text, live_gross numeric)
language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null or not coalesce(public.current_user_has_permission('refunds.read') or public.current_user_has_permission('refunds.manage'),false)
 then raise exception 'Finance access required'; end if;
 return query select a.provider_reference,a.kind,a.status,a.payment_method,a.amount_minor,a.created_at,a.verified_amount_minor,a.verified_currency,
 coalesce(sum(a.amount_minor) filter(where a.provider_domain='live' and a.status='succeeded') over(),0)
 from (
 select t.provider_reference,'trip'::text kind,t.status,t.payment_method,t.amount_minor,t.created_at,t.payment_environment,t.provider_domain,t.verified_amount_minor,t.verified_currency from public.transport_payment_attempts t
 union all
 select s.provider_reference,'subscription',s.status,s.payment_method,s.amount_minor,s.created_at,s.payment_environment,s.provider_domain,s.verified_amount_minor,s.verified_currency from public.transport_subscription_payment_attempts s
 ) a where coalesce(a.payment_environment,'unknown')=p_environment
 and strpos(lower(concat_ws(' ',a.provider_reference,a.kind,a.status,a.payment_method)),lower(trim(p_search)))>0
 order by a.created_at desc,a.provider_reference limit 30 offset greatest(p_offset,0);
end; $$;
revoke all on function public.admin_transport_payments(text,text,integer) from public,anon;
grant execute on function public.admin_transport_payments(text,text,integer) to authenticated;
create or replace function public.admin_transport_reports(p_from date, p_to date)
returns table (
  category text,
  metric text,
  value_count bigint,
  amount_minor bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'Sign in to view reports.' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then
    raise exception 'Choose a valid report period of 367 days or fewer.' using errcode = '22023';
  end if;

  if public.current_user_has_permission('reports.read') or public.current_user_has_permission('passengers.read') then
    return query select 'passengers'::text, 'Registered passengers'::text, count(*)::bigint, null::bigint
      from public.profiles p join public.user_roles ur on ur.user_id = p.id and ur.role = 'passenger'
      where p.created_at >= p_from::timestamptz and p.created_at < (p_to + 1)::timestamptz;
  end if;
  if public.current_user_has_permission('reports.read') or public.current_user_has_permission('drivers.read') or public.current_user_has_permission('drivers.approve') then
    return query select 'drivers'::text, 'Applications · ' || da.status, count(*)::bigint, null::bigint
      from public.driver_applications da
      where da.created_at >= p_from::timestamptz and da.created_at < (p_to + 1)::timestamptz
      group by da.status;
  end if;
  if public.current_user_has_permission('reports.read') or public.current_user_has_permission('bookings.read') then
    return query select 'bookings'::text, 'Bookings · ' || b.status, count(*)::bigint, null::bigint
      from public.transport_bookings b
      where b.created_at >= p_from::timestamptz and b.created_at < (p_to + 1)::timestamptz
      group by b.status;
    return query select 'routes'::text, r.name || ' · journeys', count(b.id)::bigint, null::bigint
      from public.transport_routes r
      left join public.transport_departures d on d.route_id = r.id
      left join public.transport_bookings b on b.departure_id = d.id
        and b.status in ('confirmed','completed')
        and b.created_at >= p_from::timestamptz and b.created_at < (p_to + 1)::timestamptz
      where r.status = 'published'
      group by r.id, r.name;
  end if;
  if public.current_user_has_permission('reports.read') or public.current_user_has_permission('subscriptions.read') then
    return query
      select 'payments'::text, 'Live verified trip and subscription payments'::text,
             count(*)::bigint, coalesce(sum(pay.amount_minor), 0)::bigint
      from (
        select p.amount_minor from public.transport_payment_attempts p
        where p.provider_domain = 'live' and p.status = 'succeeded' and p.verified_at >= p_from::timestamptz and p.verified_at < (p_to + 1)::timestamptz
        union all
        select p.amount_minor from public.transport_subscription_payment_attempts p
        where p.provider_domain = 'live' and p.status = 'succeeded' and coalesce(p.paid_verified_at,p.updated_at) >= p_from::timestamptz and coalesce(p.paid_verified_at,p.updated_at) < (p_to + 1)::timestamptz
      ) pay;
  end if;
  if public.current_user_has_permission('reports.read') or public.current_user_has_permission('subscriptions.read') then
    return query select 'subscriptions'::text, 'Subscription purchases · ' || s.status, count(*)::bigint, null::bigint
      from public.transport_subscriptions s
      where exists (select 1 from public.transport_subscription_payment_attempts a where a.subscription_id=s.id and a.payment_environment='live') and s.created_at >= p_from::timestamptz and s.created_at < (p_to + 1)::timestamptz
      group by s.status;
  end if;
  if public.current_user_has_permission('reports.read') or public.current_user_has_permission('support.manage') then
    return query select 'support'::text, 'Support requests · ' || sr.status, count(*)::bigint, null::bigint
      from public.support_requests sr
      where sr.created_at >= p_from::timestamptz and sr.created_at < (p_to + 1)::timestamptz
      group by sr.status;
  end if;
  if public.current_user_has_permission('reports.read') or public.current_user_has_permission('staff.manage') then
    return query select 'departments'::text, 'Active departments'::text, count(*)::bigint, null::bigint
      from public.departments d where d.active;
    return query select 'staff'::text, 'Staff access profiles · ' || sap.status, count(*)::bigint, null::bigint
      from public.staff_access_profiles sap group by sap.status;
  end if;
  if public.current_user_has_permission('reports.read') or public.current_user_has_permission('audit.read') then
    return query select 'audit'::text, 'Administrative actions'::text, count(*)::bigint, null::bigint
      from public.audit_logs a
      where a.created_at >= p_from::timestamptz and a.created_at < (p_to + 1)::timestamptz;
  end if;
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
    and (exists (select 1 from public.transport_payment_attempts a where a.booking_id = b.id and a.status = 'succeeded' and a.passenger_user_id=b.passenger_user_id and a.provider_domain=public.transport_payment_environment())
      or exists (select 1 from public.transport_subscription_usages u where u.booking_id = b.id and u.subscription_id = b.subscription_id and exists (select 1 from public.transport_subscription_payment_attempts a where a.subscription_id=u.subscription_id and a.passenger_user_id=b.passenger_user_id and a.status='succeeded' and a.provider_domain=public.transport_payment_environment())));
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
    and (exists (select 1 from public.transport_payment_attempts a where a.booking_id = b.id and a.status = 'succeeded' and a.passenger_user_id=b.passenger_user_id and a.provider_domain=public.transport_payment_environment())
      or exists (select 1 from public.transport_subscription_usages u where u.booking_id = b.id and u.subscription_id = b.subscription_id and exists (select 1 from public.transport_subscription_payment_attempts a where a.subscription_id=u.subscription_id and a.passenger_user_id=b.passenger_user_id and a.status='succeeded' and a.provider_domain=public.transport_payment_environment())));
  if v_token is null then raise exception 'A confirmed, paid boarding pass was not found.' using errcode = 'P0002'; end if;
  return 'QR:' || v_token;
end;
$$;


commit;

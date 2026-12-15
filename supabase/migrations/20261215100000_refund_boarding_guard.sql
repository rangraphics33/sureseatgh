begin;
-- A failed provider attempt stays on hold until an authorized reconciliation.
alter table public.transport_refunds add column reconciled_at timestamptz;
create function private.ticket_funding(bid uuid) returns text
language sql security definer set search_path='' as $$
 with funding as (
 select p.id, false plan,p.amount_minor from public.transport_bookings b
 join public.transport_payment_attempts p on p.booking_id=b.id and p.passenger_user_id=b.passenger_user_id
 where b.id=bid and p.status='succeeded' and p.provider_domain=public.transport_payment_environment()
 union all
 select p.id,true,p.amount_minor from public.transport_bookings b
 join public.transport_subscription_usages u on u.booking_id=b.id and u.subscription_id=b.subscription_id
 join public.transport_subscription_payment_attempts p on p.subscription_id=u.subscription_id and p.passenger_user_id=b.passenger_user_id
 where b.id=bid and p.status='succeeded' and p.provider_domain=public.transport_payment_environment()
 ), balances as (
 select f.id,f.amount_minor, sum(r.amount_minor) filter(where r.status='processed') paid,
 bool_or(r.status in ('requested','approved','processing','pending','needs_attention') or (r.status='failed' and r.reconciled_at is null)) held
 from funding f left join public.transport_refunds r on
 (case when f.plan then r.subscription_payment_attempt_id else r.payment_attempt_id end)=f.id
 and r.provider_domain=public.transport_payment_environment()
 group by f.id,f.amount_minor)
 select case when count(*)=0 then 'unfunded' when bool_or(paid>=amount_minor) then 'refunded'
 when bool_or(held) then 'refund_pending' else 'eligible' end from balances
$$;
revoke all on function private.ticket_funding(uuid) from public,anon,authenticated;

create function private.lock_refund_journey() returns trigger language plpgsql security definer set search_path='' as $$
declare item record;
begin
 if tg_op='UPDATE' then
  if old.status='processed' and (new.status,new.amount_minor) is distinct from (old.status,old.amount_minor) then
   raise exception 'Processed refund is final. Escalate discrepancies for manual review.';
  end if;
  if new.status<>old.status then new.reconciled_at:=null; end if;
 end if;
 for item in select b.id,b.journey_status from public.transport_bookings b
 where exists(select 1 from public.transport_payment_attempts p where p.id=new.payment_attempt_id and p.booking_id=b.id)
 or exists(select 1 from public.transport_subscription_payment_attempts p where p.id=new.subscription_payment_attempt_id and p.subscription_id=b.subscription_id)
 order by b.id for update of b loop
  if item.journey_status in ('boarded','completion_requested') and (tg_op='INSERT' or new.status in ('approved','processing') and old.status in ('requested','approved')) then
   raise exception 'Active journey. Refer to support after drop-off.';
  end if;
 end loop;
 return new;
end $$;
create trigger lock_refund_journey before insert or update on public.transport_refunds
 for each row execute function private.lock_refund_journey();

create function public.reconcile_failed_refund(rid uuid, evidence text) returns void language plpgsql security definer set search_path='' as $$
declare who uuid;
begin
 if not coalesce(public.current_user_has_role('super_admin'),false) or length(coalesce(trim(evidence),''))<10 then raise exception 'Authorized review required'; end if;
 update public.transport_refunds set reconciled_at=now() where id=rid and status='failed' and reconciled_at is null returning passenger_user_id into who;
 if not found then raise exception 'No failed refund awaiting review'; end if;
 perform public.write_audit_log('refund.reconciled',who,jsonb_build_object('id',rid,'reason',left(evidence,400)));
end $$;
revoke all on function public.reconcile_failed_refund(uuid,text) from public,anon;
grant execute on function public.reconcile_failed_refund(uuid,text) to authenticated;

create function private.guard_boarded_transition() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.journey_status='boarded' and old.journey_status='not_boarded' and
 (private.ticket_funding(new.id)<>'eligible' or new.status<>'confirmed' or not exists(select from public.transport_departures d where d.id=new.departure_id and d.status='boarding' and d.driver_user_id=auth.uid() and d.travel_date=(now() at time zone 'Africa/Accra')::date))
 then raise exception 'Boarding unavailable'; end if;
 return new;
end $$;
create trigger guard_boarded_transition before update of journey_status on public.transport_bookings
 for each row execute function private.guard_boarded_transition();

create or replace function public.my_ticket_state(p_booking_id uuid) returns text
language sql stable security definer set search_path='' as $$
 select case
 when private.ticket_funding(b.id) in ('refunded','refund_pending') then private.ticket_funding(b.id)
 when b.status='confirmed' and private.ticket_funding(b.id)<>'eligible' then 'unavailable'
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
create or replace function public.get_my_transport_boarding_token(p_booking_id uuid)
returns text language plpgsql stable security definer set search_path = '' as $$
declare v_token text;
begin
  if auth.uid() is null or not public.current_user_has_role('passenger') then
    raise exception 'Passenger authentication is required.' using errcode = '42501';
  end if;
  select b.boarding_token into v_token from public.transport_bookings b
  where b.id = p_booking_id and b.passenger_user_id = auth.uid() and b.status = 'confirmed'
    and b.journey_status = 'not_boarded' and private.ticket_funding(b.id)='eligible'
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
    and b.journey_status = 'not_boarded' and private.ticket_funding(b.id)='eligible'
    and exists (select 1 from public.transport_departures d where d.id=b.departure_id
      and d.status in ('scheduled','boarding') and d.travel_date >= (now() at time zone 'Africa/Accra')::date)
    and (exists (select 1 from public.transport_payment_attempts a where a.booking_id = b.id and a.status = 'succeeded' and a.passenger_user_id=b.passenger_user_id and a.provider_domain=public.transport_payment_environment())
      or exists (select 1 from public.transport_subscription_usages u where u.booking_id = b.id and u.subscription_id = b.subscription_id and exists (select 1 from public.transport_subscription_payment_attempts a where a.subscription_id=u.subscription_id and a.passenger_user_id=b.passenger_user_id and a.status='succeeded' and a.provider_domain=public.transport_payment_environment())));
  if v_token is null then raise exception 'A confirmed, paid boarding pass was not found.' using errcode = 'P0002'; end if;
  return 'QR:' || v_token;
end;
$$;
create or replace function public.verify_transport_boarding_token(p_departure_id uuid, p_token text)
returns table (
  response_code text, retry_after_seconds integer,
  booking_id uuid, booking_reference text, passenger_name text, passenger_count integer,
  pickup_stop text, dropoff_stop text, payment_status text, booking_status text,
  boarding_status text, eligible boolean, reason text
)
language plpgsql security definer set search_path = '' as $$
declare
  v_gate record;
  v_departure public.transport_departures%rowtype;
  v_booking public.transport_bookings%rowtype;
  v_name text;
  v_pickup text;
  v_dropoff text;
  v_payment_status text;
  v_entitled boolean;
  v_is_qr boolean := coalesce(p_token ~ '^QR:[0-9a-f]{48}$', false);
begin
  select * into v_gate from private.transport_boarding_attempt_gate(auth.uid(), p_departure_id, false, not v_is_qr);
  if v_gate.response_code = 'UNAUTHORIZED' then
    return query select 'UNAUTHORIZED', 0, null::uuid, null::text, null::text, null::integer, null::text, null::text, null::text, null::text, null::text, false, null::text;
    return;
  elsif v_gate.response_code = 'RATE_LIMITED' then
    return query select 'RATE_LIMITED', v_gate.retry_after_seconds, null::uuid, null::text, null::text, null::integer, null::text, null::text, null::text, null::text, null::text, false, null::text;
    return;
  end if;

  select d.* into v_departure from public.transport_departures d
    where d.id = p_departure_id and d.driver_user_id = auth.uid() and d.status = 'boarding';
  if not found or (not v_is_qr and (p_token is null or p_token !~ '^[0-9]{4}$')) then
    select * into v_gate from private.transport_boarding_attempt_gate(auth.uid(), p_departure_id, true);
    return query select v_gate.response_code, v_gate.retry_after_seconds, null::uuid, null::text, null::text, null::integer, null::text, null::text, null::text, null::text, null::text, false, null::text;
    return;
  end if;

  select b.* into v_booking from public.transport_bookings b
    where b.departure_id = p_departure_id
      and (case when v_is_qr then b.boarding_qr_token = substring(p_token from 4) else b.boarding_token = p_token end);
  if not found then
    if v_is_qr then
      return query select 'INVALID_CODE'::text, 0, null::uuid, null::text, null::text, null::integer, null::text, null::text, null::text, null::text, null::text, false, null::text;
    else
      select * into v_gate from private.transport_boarding_attempt_gate(auth.uid(), p_departure_id, true);
      return query select v_gate.response_code, v_gate.retry_after_seconds, null::uuid, null::text, null::text, null::integer, null::text, null::text, null::text, null::text, null::text, false, null::text;
    end if;
    return;
  end if;

  select a.status into v_payment_status from public.transport_payment_attempts a where a.booking_id = v_booking.id;
  v_entitled := v_booking.subscription_id is not null and exists (
    select 1 from public.transport_subscription_usages u
    where u.booking_id = v_booking.id and u.subscription_id = v_booking.subscription_id
  );
  if (private.ticket_funding(v_booking.id)<>'eligible' or v_departure.travel_date<>(now() at time zone 'Africa/Accra')::date or v_booking.status <> 'confirmed' or v_booking.journey_status <> 'not_boarded'
      or v_departure.status <> 'boarding' or (coalesce(v_payment_status, '') <> 'succeeded' and not v_entitled)) then
    return query select case when v_booking.journey_status <> 'not_boarded' then 'ALREADY_BOARDED' else 'BOOKING_UNAVAILABLE' end,
      0, null::uuid, null::text, null::text, null::integer, null::text, null::text, null::text, null::text, null::text, false,
      case when v_booking.journey_status <> 'not_boarded' then 'This passenger has already been boarded.' else 'This booking is not eligible for boarding.' end;
    return;
  end if;

  select coalesce(nullif(btrim(p.full_name), ''), 'Passenger'), pickup.stop_name, dropoff.stop_name
    into v_name, v_pickup, v_dropoff
  from public.profiles p
  join public.transport_route_stops pickup on pickup.route_id = v_departure.route_id and pickup.stop_index = v_booking.pickup_stop_index
  join public.transport_route_stops dropoff on dropoff.route_id = v_departure.route_id and dropoff.stop_index = v_booking.dropoff_stop_index
  where p.id = v_booking.passenger_user_id;

  return query select 'VERIFIED'::text, 0, v_booking.id, v_booking.booking_code, v_name, 1,
    v_pickup, v_dropoff, case when v_entitled then 'succeeded' else coalesce(v_payment_status, 'unpaid') end,
    v_booking.status, v_booking.journey_status, true, null::text;
end;
$$;

create or replace function public.confirm_transport_boarding(p_departure_id uuid, p_token text)
returns table (response_code text, retry_after_seconds integer, booking_id uuid, journey_status text)
language plpgsql security definer set search_path = '' as $$
declare
  v_gate record;
  v_departure public.transport_departures%rowtype;
  v_booking public.transport_bookings%rowtype;
  v_payment_ok boolean;
  v_is_qr boolean := coalesce(p_token ~ '^QR:[0-9a-f]{48}$', false);
begin
  select * into v_gate from private.transport_boarding_attempt_gate(auth.uid(), p_departure_id, false, not v_is_qr);
  if v_gate.response_code = 'UNAUTHORIZED' then
    return query select 'UNAUTHORIZED', 0, null::uuid, null::text; return;
  elsif v_gate.response_code = 'RATE_LIMITED' then
    return query select 'RATE_LIMITED', v_gate.retry_after_seconds, null::uuid, null::text; return;
  end if;
  if not v_is_qr and (p_token is null or p_token !~ '^[0-9]{4}$') then
    select * into v_gate from private.transport_boarding_attempt_gate(auth.uid(), p_departure_id, true);
    return query select v_gate.response_code, v_gate.retry_after_seconds, null::uuid, null::text; return;
  end if;

  select d.* into v_departure from public.transport_departures d
    where d.id = p_departure_id and d.driver_user_id = auth.uid() and d.status = 'boarding' for update;
  if not found then return query select 'DEPARTURE_UNAVAILABLE', 0, null::uuid, null::text; return; end if;
  select b.* into v_booking from public.transport_bookings b
    where b.departure_id = p_departure_id
      and (case when v_is_qr then b.boarding_qr_token = substring(p_token from 4) else b.boarding_token = p_token end)
    for update;
  if not found then
    if v_is_qr then return query select 'INVALID_CODE'::text, 0, null::uuid, null::text; return; end if;
    select * into v_gate from private.transport_boarding_attempt_gate(auth.uid(), p_departure_id, true);
    return query select v_gate.response_code, v_gate.retry_after_seconds, null::uuid, null::text; return;
  end if;
  if private.ticket_funding(v_booking.id)<>'eligible' or v_departure.travel_date<>(now() at time zone 'Africa/Accra')::date or v_booking.status <> 'confirmed' or v_booking.journey_status <> 'not_boarded' then
    return query select case when v_booking.journey_status <> 'not_boarded' then 'ALREADY_BOARDED' else 'BOOKING_UNAVAILABLE' end,
      0, null::uuid, null::text; return;
  end if;
  select exists(select 1 from public.transport_payment_attempts a where a.booking_id = v_booking.id and a.status = 'succeeded')
    or (v_booking.subscription_id is not null and exists (
      select 1 from public.transport_subscription_usages u where u.booking_id = v_booking.id and u.subscription_id = v_booking.subscription_id
    )) into v_payment_ok;
  if not v_payment_ok then return query select 'BOOKING_UNAVAILABLE', 0, null::uuid, null::text; return; end if;

  update public.transport_bookings set journey_status = 'boarded', boarded_at = clock_timestamp() where id = v_booking.id;
  insert into public.transport_events(booking_id, departure_id, actor_user_id, event_type)
    values (v_booking.id, p_departure_id, auth.uid(), 'boarding_verified');
  insert into public.audit_logs(actor_id, subject_user_id, action, details)
    values (auth.uid(), auth.uid(), 'transport.boarding_confirmed', jsonb_build_object('departure_id', p_departure_id, 'booking_id', v_booking.id));
  return query select 'BOARDED'::text, 0, v_booking.id, 'boarded'::text;
end;
$$;
commit;

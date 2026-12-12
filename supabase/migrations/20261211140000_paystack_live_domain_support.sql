begin;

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
  v_now timestamptz := clock_timestamp();
  v_valid boolean;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Trusted payment service required.' using errcode = '42501';
  end if;
  select * into v_attempt from public.transport_payment_attempts a
  where a.provider_reference = p_provider_reference for update;
  if not found then raise exception 'Payment reference not found.' using errcode = 'P0002'; end if;
  select * into v_booking from public.transport_bookings b
  where b.id = v_attempt.booking_id for update;
  if not found then raise exception 'Booking not found.' using errcode = 'P0002'; end if;

  if v_attempt.status in ('succeeded', 'succeeded_unapplied', 'review_required') then
    payment_status := v_attempt.status; booking_status := v_booking.status; return next; return;
  end if;
  if not coalesce(p_provider_says_success, false) then
    payment_status := v_attempt.status; booking_status := v_booking.status; return next; return;
  end if;

  -- Domain is derived from an independently verified Paystack transaction.
  -- The Edge Function verifies it with the configured test/live server key.
  v_valid := p_amount_minor = v_attempt.amount_minor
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

  perform 1 from public.transport_departures d where d.id = v_booking.departure_id for update;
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

revoke all on function public.confirm_transport_booking_payment(text, text, bigint, text, text, boolean)
  from public, anon, authenticated;
grant execute on function public.confirm_transport_booking_payment(text, text, bigint, text, text, boolean)
  to service_role;

commit;

-- Passenger scoped payment history over the existing trip and subscription
-- payment-attempt tables. No payment tables are duplicated.
create function public.list_my_transport_payment_history(p_limit integer default 50)
returns table (
  payment_id uuid,
  payment_type text,
  transaction_reference text,
  booking_id uuid,
  booking_reference text,
  subscription_id uuid,
  amount_minor bigint,
  currency text,
  payment_status text,
  refund_status text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.current_user_has_role('passenger') then
    raise exception 'Passenger authentication is required.' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'Payment history limit is invalid.' using errcode = '22023';
  end if;

  return query
  select combined.payment_id, combined.payment_type, combined.transaction_reference,
         combined.booking_id, combined.booking_reference, combined.subscription_id,
         combined.amount_minor, combined.currency, combined.payment_status,
         combined.refund_status, combined.created_at
  from (
    select p.id payment_id, 'trip'::text payment_type, p.provider_reference transaction_reference,
           b.id booking_id, b.booking_code booking_reference, b.subscription_id,
           p.amount_minor, p.currency, p.status payment_status, null::text refund_status,
           coalesce(p.initialized_at, p.created_at) created_at
    from public.transport_payment_attempts p
    join public.transport_bookings b on b.id = p.booking_id
    where p.passenger_user_id = auth.uid() and b.passenger_user_id = auth.uid()
    union all
    select p.id, 'subscription'::text, p.provider_reference,
           null::uuid, null::text, p.subscription_id,
           p.amount_minor, p.currency, p.status, null::text,
           p.created_at
    from public.transport_subscription_payment_attempts p
    join public.transport_subscriptions s on s.id = p.subscription_id
    where p.passenger_user_id = auth.uid() and s.passenger_user_id = auth.uid()
  ) combined
  order by combined.created_at desc
  limit p_limit;
end;
$$;

revoke all on function public.list_my_transport_payment_history(integer) from public, anon;
grant execute on function public.list_my_transport_payment_history(integer) to authenticated;

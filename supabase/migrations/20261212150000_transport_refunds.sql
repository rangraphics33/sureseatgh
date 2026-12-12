-- Refund tracking over the existing verified trip/subscription payment rows.
create table public.transport_refunds (
  id uuid primary key default gen_random_uuid(),
  payment_attempt_id uuid references public.transport_payment_attempts(id) on delete restrict,
  subscription_payment_attempt_id uuid references public.transport_subscription_payment_attempts(id) on delete restrict,
  passenger_user_id uuid not null references auth.users(id) on delete restrict,
  idempotency_key text not null,
  provider text not null default 'paystack' check (provider = 'paystack'),
  provider_refund_reference text not null unique,
  provider_refund_id text,
  provider_domain text not null check (provider_domain in ('test', 'live')),
  requested_amount_minor bigint not null check (requested_amount_minor > 0),
  amount_minor bigint not null check (amount_minor > 0),
  currency text not null default 'GHS' check (currency = 'GHS'),
  status text not null default 'requested'
    check (status in ('requested', 'approved', 'rejected', 'processing', 'pending', 'needs_attention', 'processed', 'failed')),
  reason text not null check (length(btrim(reason)) between 5 and 1000),
  decision_note text,
  failure_code text,
  requested_by uuid not null references auth.users(id) on delete restrict,
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  provider_updated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (passenger_user_id, idempotency_key),
  check ((payment_attempt_id is null) <> (subscription_payment_attempt_id is null)),
  check (idempotency_key ~ '^[A-Za-z0-9_-]{8,128}$'),
  check (decision_note is null or length(decision_note) <= 1000),
  check (failure_code is null or length(failure_code) <= 100)
);

create index transport_refunds_passenger_created_idx on public.transport_refunds(passenger_user_id, created_at desc);
create index transport_refunds_status_created_idx on public.transport_refunds(status, created_at desc);
create unique index transport_refunds_provider_id_idx on public.transport_refunds(provider_refund_id) where provider_refund_id is not null;
create trigger transport_refunds_set_updated_at before update on public.transport_refunds
for each row execute function public.set_updated_at();

alter table public.transport_refunds enable row level security;
revoke all on public.transport_refunds from public, anon, authenticated;
grant select on public.transport_refunds to authenticated;
create policy transport_refunds_read_owner_or_authorized on public.transport_refunds
for select to authenticated using (
  passenger_user_id = auth.uid()
  or public.current_user_has_permission('refunds.read')
  or public.current_user_has_permission('refunds.manage')
);

alter table public.transport_notifications
  drop constraint if exists transport_notifications_event_type_check;
alter table public.transport_notifications
  add constraint transport_notifications_event_type_check check (event_type in (
    'booking_confirmed', 'booking_cancelled', 'booking_expired',
    'boarding_verified', 'completion_requested', 'journey_completed',
    'departure_updated', 'departure_cancelled',
    'support_request_created', 'support_request_replied',
    'driver_application_approved', 'driver_application_rejected',
    'refund_requested', 'refund_approved', 'refund_rejected',
    'refund_processed', 'refund_failed', 'refund_needs_attention'
  ));

create function public.request_transport_refund(
  p_payment_attempt_id uuid,
  p_subscription_payment_attempt_id uuid,
  p_amount_minor bigint,
  p_reason text,
  p_idempotency_key text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_passenger_id uuid := auth.uid();
  v_original bigint;
  v_paid_at timestamptz;
  v_domain text;
  v_transaction_reference text;
  v_refund_id uuid;
  v_reserved bigint;
  v_amount bigint;
  v_reference text;
  v_currency text;
begin
  if v_passenger_id is null or not public.current_user_has_role('passenger') then
    raise exception 'Passenger authentication is required.' using errcode = '42501';
  end if;
  if (p_payment_attempt_id is null) = (p_subscription_payment_attempt_id is null)
     or p_amount_minor is null or p_amount_minor <= 0
     or p_reason is null or length(btrim(p_reason)) not between 5 and 1000
     or p_idempotency_key is null or p_idempotency_key !~ '^[A-Za-z0-9_-]{8,128}$' then
    raise exception 'Refund request details are invalid.' using errcode = '22023';
  end if;

  select id into v_refund_id from public.transport_refunds
  where passenger_user_id = v_passenger_id and idempotency_key = p_idempotency_key;
  if v_refund_id is not null then
    if not exists (
      select 1 from public.transport_refunds r where r.id = v_refund_id
        and r.payment_attempt_id is not distinct from p_payment_attempt_id
        and r.subscription_payment_attempt_id is not distinct from p_subscription_payment_attempt_id
        and r.amount_minor = p_amount_minor
    ) then raise exception 'This request key was already used for a different refund.' using errcode = '23505'; end if;
    return v_refund_id;
  end if;

  if p_payment_attempt_id is not null then
    select p.amount_minor, p.verified_at, p.provider_domain, p.provider_reference, p.currency
      into v_original, v_paid_at, v_domain, v_transaction_reference, v_currency
    from public.transport_payment_attempts p
    join public.transport_bookings b on b.id = p.booking_id and b.passenger_user_id = v_passenger_id
    where p.id = p_payment_attempt_id and p.passenger_user_id = v_passenger_id and p.status = 'succeeded'
    for update of p;
  else
    select p.amount_minor, p.created_at, p.provider_domain, p.provider_reference, p.currency
      into v_original, v_paid_at, v_domain, v_transaction_reference, v_currency
    from public.transport_subscription_payment_attempts p
    join public.transport_subscriptions s on s.id = p.subscription_id and s.passenger_user_id = v_passenger_id
    where p.id = p_subscription_payment_attempt_id and p.passenger_user_id = v_passenger_id and p.status = 'succeeded'
    for update of p;
  end if;
  if not found or v_paid_at is null or v_paid_at < now() - interval '1 year' or v_currency <> 'GHS'
     or v_domain not in ('test','live') then
    raise exception 'This payment is not eligible for a refund request.' using errcode = '23514';
  end if;

  select coalesce(sum(r.amount_minor), 0) into v_reserved
  from public.transport_refunds r
  where r.status in ('requested','approved','processing','pending','needs_attention','processed')
    and ((p_payment_attempt_id is not null and r.payment_attempt_id = p_payment_attempt_id)
      or (p_subscription_payment_attempt_id is not null and r.subscription_payment_attempt_id = p_subscription_payment_attempt_id));
  if p_amount_minor > v_original - v_reserved then
    raise exception 'The requested amount exceeds the remaining refundable balance.' using errcode = '23514';
  end if;

  v_amount := p_amount_minor;
  v_reference := 'SS-RF-' || replace(gen_random_uuid()::text, '-', '');
  insert into public.transport_refunds(
    payment_attempt_id, subscription_payment_attempt_id, passenger_user_id, idempotency_key,
    provider_refund_reference, provider_domain, requested_amount_minor, amount_minor, currency, reason, requested_by
  ) values (
    p_payment_attempt_id, p_subscription_payment_attempt_id, v_passenger_id, p_idempotency_key,
    v_reference, v_domain, v_amount, v_amount, v_currency, btrim(p_reason), v_passenger_id
  ) returning id into v_refund_id;
  perform public.write_audit_log('refund.requested', v_passenger_id, jsonb_build_object(
    'refund_id', v_refund_id, 'payment_reference', v_transaction_reference,
    'amount_minor', v_amount, 'currency', v_currency
  ));
  perform public.enqueue_transport_notification(v_passenger_id, 'refund:' || v_refund_id || ':requested',
    'refund_requested', 'Refund request received', 'Your refund request is waiting for review.');
  return v_refund_id;
end;
$$;

create function public.list_my_transport_refunds()
returns table (
  refund_id uuid, payment_type text, payment_reference text, amount_minor bigint,
  currency text, status text, reason text, decision_note text, created_at timestamptz,
  provider_refund_reference text
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.current_user_has_role('passenger') then
    raise exception 'Passenger authentication is required.' using errcode = '42501';
  end if;
  return query select r.id,
    case when r.payment_attempt_id is not null then 'trip' else 'subscription' end,
    coalesce(tp.provider_reference, sp.provider_reference), r.amount_minor, r.currency, r.status,
    r.reason, r.decision_note, r.created_at, r.provider_refund_reference
  from public.transport_refunds r
  left join public.transport_payment_attempts tp on tp.id = r.payment_attempt_id
  left join public.transport_subscription_payment_attempts sp on sp.id = r.subscription_payment_attempt_id
  where r.passenger_user_id = auth.uid() order by r.created_at desc limit 100;
end;
$$;

create or replace function public.list_my_transport_payment_history(p_limit integer default 50)
returns table (
  payment_id uuid, payment_type text, transaction_reference text, booking_id uuid,
  booking_reference text, subscription_id uuid, amount_minor bigint, currency text,
  payment_status text, refund_status text, created_at timestamptz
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
    x.payment_status, x.refund_status, x.created_at
  from (
    select p.id payment_id, 'trip'::text payment_type, p.provider_reference transaction_reference,
      b.id booking_id, b.booking_code booking_reference, b.subscription_id, p.amount_minor,
      p.currency, p.status payment_status,
      (select r.status from public.transport_refunds r where r.payment_attempt_id = p.id
        order by r.created_at desc limit 1) refund_status,
      coalesce(p.initialized_at, p.created_at) created_at
    from public.transport_payment_attempts p
    join public.transport_bookings b on b.id = p.booking_id
    where p.passenger_user_id = auth.uid() and b.passenger_user_id = auth.uid()
    union all
    select p.id, 'subscription'::text, p.provider_reference, null::uuid, null::text,
      p.subscription_id, p.amount_minor, p.currency, p.status,
      (select r.status from public.transport_refunds r where r.subscription_payment_attempt_id = p.id
        order by r.created_at desc limit 1), p.created_at
    from public.transport_subscription_payment_attempts p
    join public.transport_subscriptions s on s.id = p.subscription_id
    where p.passenger_user_id = auth.uid() and s.passenger_user_id = auth.uid()
  ) x order by x.created_at desc limit p_limit;
end;
$$;

create function public.admin_list_transport_refunds()
returns table (
  refund_id uuid, passenger_user_id uuid, payment_type text, payment_reference text,
  booking_reference text, amount_minor bigint, requested_amount_minor bigint,
  original_amount_minor bigint, currency text, status text, reason text,
  decision_note text, created_at timestamptz, provider_domain text
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (public.current_user_has_permission('refunds.read') or public.current_user_has_permission('refunds.manage')) then
    raise exception 'Refund report access is required.' using errcode = '42501';
  end if;
  return query
  select r.id, r.passenger_user_id,
    case when r.payment_attempt_id is not null then 'trip' else 'subscription' end,
    coalesce(tp.provider_reference, sp.provider_reference), b.booking_code,
    r.amount_minor, r.requested_amount_minor,
    coalesce(tp.amount_minor, sp.amount_minor), r.currency, r.status, r.reason,
    r.decision_note, r.created_at, r.provider_domain
  from public.transport_refunds r
  left join public.transport_payment_attempts tp on tp.id = r.payment_attempt_id
  left join public.transport_bookings b on b.id = tp.booking_id
  left join public.transport_subscription_payment_attempts sp on sp.id = r.subscription_payment_attempt_id
  order by r.created_at desc limit 500;
end;
$$;

create function public.review_transport_refund(
  p_refund_id uuid, p_decision text, p_amount_minor bigint, p_decision_note text
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_refund public.transport_refunds%rowtype;
  v_original bigint;
  v_reserved bigint;
begin
  if not public.current_user_has_permission('refunds.manage') then
    raise exception 'Permission to manage refunds is required.' using errcode = '42501';
  end if;
  if p_decision not in ('approved','rejected') or p_decision_note is not null and length(p_decision_note) > 1000 then
    raise exception 'Refund decision is invalid.' using errcode = '22023';
  end if;
  select * into v_refund from public.transport_refunds where id = p_refund_id for update;
  if not found or v_refund.status <> 'requested' then
    raise exception 'This refund is no longer awaiting review.' using errcode = '23514';
  end if;
  if p_decision = 'approved' then
    if p_amount_minor is null or p_amount_minor <= 0 or p_amount_minor > v_refund.amount_minor then
      raise exception 'Approved refund amount must be positive and no more than the requested amount.' using errcode = '22023';
    end if;
    if v_refund.payment_attempt_id is not null then
      select p.amount_minor into v_original from public.transport_payment_attempts p where p.id = v_refund.payment_attempt_id for update;
    else
      select p.amount_minor into v_original from public.transport_subscription_payment_attempts p where p.id = v_refund.subscription_payment_attempt_id for update;
    end if;
    select coalesce(sum(r.amount_minor), 0) into v_reserved from public.transport_refunds r
      where r.id <> v_refund.id and r.status in ('requested','approved','processing','pending','needs_attention','processed')
        and ((v_refund.payment_attempt_id is not null and r.payment_attempt_id = v_refund.payment_attempt_id)
          or (v_refund.subscription_payment_attempt_id is not null and r.subscription_payment_attempt_id = v_refund.subscription_payment_attempt_id));
    if p_amount_minor > v_original - v_reserved then
      raise exception 'The approved amount exceeds the remaining refundable balance.' using errcode = '23514';
    end if;
  else
    p_amount_minor := v_refund.amount_minor;
  end if;
  update public.transport_refunds set status = p_decision, amount_minor = p_amount_minor,
    decision_note = nullif(btrim(p_decision_note), ''), reviewed_by = auth.uid(), reviewed_at = now()
    where id = v_refund.id;
  perform public.write_audit_log('refund.' || p_decision, v_refund.passenger_user_id,
    jsonb_build_object('refund_id', v_refund.id, 'amount_minor', p_amount_minor, 'currency', v_refund.currency));
  perform public.enqueue_transport_notification(v_refund.passenger_user_id, 'refund:' || v_refund.id || ':' || p_decision,
    'refund_' || p_decision, case when p_decision = 'approved' then 'Refund approved' else 'Refund request declined' end,
    case when p_decision = 'approved' then 'Your refund is approved and will be processed.' else 'Your refund request was declined. Open the request to view the review note.' end);
end;
$$;

create function public.claim_transport_refund(p_refund_id uuid)
returns table (refund_id uuid, provider_refund_reference text, transaction_reference text,
  amount_minor bigint, currency text, provider_domain text, reason text)
language plpgsql security definer set search_path = '' as $$
declare v_refund public.transport_refunds%rowtype; v_transaction text;
begin
  if auth.role() <> 'service_role' then raise exception 'Trusted refund service required.' using errcode = '42501'; end if;
  select * into v_refund from public.transport_refunds where id = p_refund_id for update;
  if not found or v_refund.status not in ('approved','processing') then
    raise exception 'This refund is not approved for provider processing.' using errcode = '23514';
  end if;
  if v_refund.payment_attempt_id is not null then
    select provider_reference into v_transaction from public.transport_payment_attempts where id = v_refund.payment_attempt_id;
  else
    select provider_reference into v_transaction from public.transport_subscription_payment_attempts where id = v_refund.subscription_payment_attempt_id;
  end if;
  update public.transport_refunds set status = 'processing' where id = v_refund.id and status = 'approved';
  return query select v_refund.id, v_refund.provider_refund_reference, v_transaction,
    v_refund.amount_minor, v_refund.currency, v_refund.provider_domain, v_refund.reason;
end;
$$;

create function public.record_transport_refund_result(
  p_provider_refund_reference text, p_provider_status text, p_provider_refund_id text, p_failure_code text default null
) returns void
language plpgsql security definer set search_path = '' as $$
declare v_refund public.transport_refunds%rowtype; v_status text;
begin
  if auth.role() <> 'service_role' then raise exception 'Trusted refund service required.' using errcode = '42501'; end if;
  v_status := case p_provider_status
    when 'processed' then 'processed' when 'failed' then 'failed' when 'needs-attention' then 'needs_attention'
    when 'processing' then 'processing' else 'pending' end;
  select * into v_refund from public.transport_refunds where provider_refund_reference = p_provider_refund_reference for update;
  if not found then raise exception 'Refund reference not found.' using errcode = 'P0002'; end if;
  if v_refund.status in ('rejected','requested') then raise exception 'Refund was not approved.' using errcode = '23514'; end if;
  update public.transport_refunds set status = v_status, provider_refund_id = p_provider_refund_id,
    failure_code = left(p_failure_code,100), provider_updated_at = now()
  where id = v_refund.id;
  if v_status in ('processed','failed','needs_attention') then
    perform public.write_audit_log('refund.provider_' || v_status, v_refund.passenger_user_id,
      jsonb_build_object('refund_id', v_refund.id, 'amount_minor', v_refund.amount_minor, 'currency', v_refund.currency));
    perform public.enqueue_transport_notification(v_refund.passenger_user_id, 'refund:' || v_refund.id || ':provider:' || v_status,
      'refund_' || v_status, case when v_status = 'processed' then 'Refund processed' when v_status = 'failed' then 'Refund could not be processed' else 'Refund needs attention' end,
      case when v_status = 'processed' then 'Paystack has processed your refund. Your bank may take several business days to show it.' when v_status = 'failed' then 'Paystack could not process this refund. Support will review it.' else 'Paystack needs additional information to complete this refund. Support will contact you.' end);
  end if;
end;
$$;

revoke all on function public.request_transport_refund(uuid,uuid,bigint,text,text) from public, anon;
revoke all on function public.list_my_transport_refunds() from public, anon;
revoke all on function public.admin_list_transport_refunds() from public, anon;
revoke all on function public.review_transport_refund(uuid,text,bigint,text) from public, anon;
revoke all on function public.claim_transport_refund(uuid) from public, anon, authenticated;
revoke all on function public.record_transport_refund_result(text,text,text,text) from public, anon, authenticated;
grant execute on function public.request_transport_refund(uuid,uuid,bigint,text,text) to authenticated;
grant execute on function public.list_my_transport_refunds() to authenticated;
grant execute on function public.admin_list_transport_refunds() to authenticated;
grant execute on function public.review_transport_refund(uuid,text,bigint,text) to authenticated;
grant execute on function public.claim_transport_refund(uuid) to service_role;
grant execute on function public.record_transport_refund_result(text,text,text,text) to service_role;
revoke all on function public.list_my_transport_payment_history(integer) from public, anon;
grant execute on function public.list_my_transport_payment_history(integer) to authenticated;

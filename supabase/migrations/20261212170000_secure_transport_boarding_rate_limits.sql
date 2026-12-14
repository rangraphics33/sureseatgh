begin;

-- Boarding codes are four decimal digits and unique within a departure. The
-- driver verification RPC is already scoped to the driver's assigned run.
drop index if exists public.transport_bookings_boarding_token_uidx;
alter table public.transport_bookings add column if not exists boarding_qr_token text;
create unique index if not exists transport_bookings_departure_boarding_code_uidx
  on public.transport_bookings(departure_id, boarding_token)
  where boarding_token is not null;
create unique index if not exists transport_bookings_boarding_qr_token_uidx
  on public.transport_bookings(boarding_qr_token)
  where boarding_qr_token is not null;

create or replace function public.generate_transport_boarding_code(
  p_departure_id uuid,
  p_exclude_booking_id uuid default null
) returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_random bytea;
  v_number bigint;
  v_code text;
  v_attempt integer := 0;
begin
  perform 1 from public.transport_departures d where d.id = p_departure_id for update;
  if not found then
    raise exception 'Departure not found for boarding code.' using errcode = 'P0002';
  end if;

  loop
    v_random := extensions.gen_random_bytes(4);
    v_number := get_byte(v_random, 0)::bigint * 16777216
      + get_byte(v_random, 1)::bigint * 65536
      + get_byte(v_random, 2)::bigint * 256
      + get_byte(v_random, 3)::bigint;
    v_code := lpad((v_number % 10000)::text, 4, '0');
    exit when not exists (
      select 1 from public.transport_bookings b
      where b.departure_id = p_departure_id
        and b.boarding_token = v_code
        and (p_exclude_booking_id is null or b.id <> p_exclude_booking_id)
    );
    v_attempt := v_attempt + 1;
    if v_attempt >= 100 then
      raise exception 'Could not allocate a unique boarding code for this departure.' using errcode = '23505';
    end if;
  end loop;
  return v_code;
end;
$$;

revoke all on function public.generate_transport_boarding_code(uuid, uuid) from public, anon, authenticated;

-- Existing passengers receive a new code when this migration is applied.
do $$
declare
  v_booking record;
begin
  for v_booking in
    select b.id, b.departure_id
    from public.transport_bookings b
    where b.status in ('confirmed', 'completed')
      and b.boarding_token is not null
    order by b.departure_id, b.id
  loop
    update public.transport_bookings b
    set boarding_token = public.generate_transport_boarding_code(v_booking.departure_id, v_booking.id)
    where b.id = v_booking.id;
  end loop;
end;
$$;

create or replace function public.assign_transport_boarding_token()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_assign_new_code boolean := new.boarding_token is null;
begin
  if tg_op = 'UPDATE' then
    v_assign_new_code := v_assign_new_code
      or new.departure_id is distinct from old.departure_id
      or (new.status = 'confirmed' and old.status not in ('confirmed', 'completed'));
  end if;
  if new.status in ('confirmed', 'completed') and v_assign_new_code then
    new.boarding_token := public.generate_transport_boarding_code(new.departure_id,
      case when tg_op = 'UPDATE' then old.id else null end);
  end if;
  return new;
end;
$$;

drop trigger if exists transport_bookings_assign_boarding_token on public.transport_bookings;
create trigger transport_bookings_assign_boarding_token
before insert or update of status, departure_id on public.transport_bookings
for each row execute function public.assign_transport_boarding_token();

comment on column public.transport_bookings.boarding_token is
  'Four-digit boarding code, unique only within its departure; exposed to the passenger through the owner-scoped RPC.';

create or replace function public.generate_transport_boarding_qr_token()
returns text language plpgsql security definer set search_path = '' as $$
declare v_token text; v_attempt integer := 0;
begin
  loop
    v_token := encode(extensions.gen_random_bytes(24), 'hex');
    exit when not exists (select 1 from public.transport_bookings b where b.boarding_qr_token = v_token);
    v_attempt := v_attempt + 1;
    if v_attempt >= 10 then raise exception 'Could not allocate a unique QR boarding credential.' using errcode = '23505'; end if;
  end loop;
  return v_token;
end;
$$;
revoke all on function public.generate_transport_boarding_qr_token() from public, anon, authenticated;

-- Reissue both credentials together: the short code remains human-friendly,
-- while QR payloads carry a separate 192-bit opaque credential.
do $$
declare v_booking record;
begin
  for v_booking in
    select b.id, b.departure_id from public.transport_bookings b
    where b.status in ('confirmed', 'completed') order by b.departure_id, b.id
  loop
    update public.transport_bookings b
      set boarding_qr_token = public.generate_transport_boarding_qr_token()
      where b.id = v_booking.id;
  end loop;
end;
$$;

create or replace function public.assign_transport_boarding_token()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_assign_new_code boolean := new.boarding_token is null;
  v_assign_new_qr boolean := new.boarding_qr_token is null;
begin
  if tg_op = 'UPDATE' then
    v_assign_new_code := v_assign_new_code or new.departure_id is distinct from old.departure_id
      or (new.status = 'confirmed' and old.status not in ('confirmed', 'completed'));
    v_assign_new_qr := v_assign_new_qr or new.departure_id is distinct from old.departure_id
      or (new.status = 'confirmed' and old.status not in ('confirmed', 'completed'));
  end if;
  if new.status in ('confirmed', 'completed') then
    if v_assign_new_code then
      new.boarding_token := public.generate_transport_boarding_code(new.departure_id,
        case when tg_op = 'UPDATE' then old.id else null end);
    end if;
    if v_assign_new_qr then new.boarding_qr_token := public.generate_transport_boarding_qr_token(); end if;
  else
    new.boarding_token := null;
    new.boarding_qr_token := null;
  end if;
  return new;
end;
$$;
drop trigger if exists transport_bookings_assign_boarding_token on public.transport_bookings;
create trigger transport_bookings_assign_boarding_token
before insert or update of status, departure_id on public.transport_bookings
for each row execute function public.assign_transport_boarding_token();
revoke all on function public.assign_transport_boarding_token() from public, anon, authenticated;
comment on column public.transport_bookings.boarding_qr_token is
  'Separate high-entropy QR credential; never returned through table access or embedded passenger details.';

create or replace function public.get_my_transport_boarding_token(p_booking_id uuid)
returns text language plpgsql stable security definer set search_path = '' as $$
declare v_token text;
begin
  if auth.uid() is null or not public.current_user_has_role('passenger') then
    raise exception 'Passenger authentication is required.' using errcode = '42501';
  end if;
  select b.boarding_token into v_token from public.transport_bookings b
  where b.id = p_booking_id and b.passenger_user_id = auth.uid() and b.status = 'confirmed'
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
    and (exists (select 1 from public.transport_payment_attempts a where a.booking_id = b.id and a.status = 'succeeded')
      or exists (select 1 from public.transport_subscription_usages u where u.booking_id = b.id and u.subscription_id = b.subscription_id));
  if v_token is null then raise exception 'A confirmed, paid boarding pass was not found.' using errcode = 'P0002'; end if;
  return 'QR:' || v_token;
end;
$$;
revoke all on function public.get_my_transport_boarding_token(uuid) from public, anon;
revoke all on function public.get_my_transport_boarding_qr_token(uuid) from public, anon;
grant execute on function public.get_my_transport_boarding_token(uuid) to authenticated;
grant execute on function public.get_my_transport_boarding_qr_token(uuid) to authenticated;
-- Private, database-enforced boarding verification limits. The lock is driver
-- wide so changing assigned departures cannot be used to evade the threshold.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.transport_boarding_verification_attempts (
  driver_user_id uuid not null references auth.users(id) on delete cascade,
  departure_id uuid not null references public.transport_departures(id) on delete cascade,
  failed_attempt_count integer not null default 0 check (failed_attempt_count >= 0),
  window_started_at timestamptz not null default clock_timestamp(),
  last_failed_at timestamptz,
  cooldown_until timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (driver_user_id, departure_id)
);
create index if not exists transport_boarding_attempts_cooldown_idx
  on private.transport_boarding_verification_attempts(driver_user_id, cooldown_until)
  where cooldown_until is not null;
create index if not exists transport_boarding_attempts_retention_idx
  on private.transport_boarding_verification_attempts(updated_at);
alter table private.transport_boarding_verification_attempts enable row level security;
revoke all on private.transport_boarding_verification_attempts from public, anon, authenticated;

create table if not exists private.transport_boarding_security_config (
  singleton boolean primary key default true check (singleton),
  max_failed_attempts integer not null check (max_failed_attempts between 1 and 20),
  window_seconds integer not null check (window_seconds between 60 and 3600),
  cooldown_seconds integer not null check (cooldown_seconds between 60 and 3600),
  updated_at timestamptz not null default clock_timestamp()
);
insert into private.transport_boarding_security_config(singleton, max_failed_attempts, window_seconds, cooldown_seconds)
values (true, 5, 300, 300)
on conflict (singleton) do nothing;
alter table private.transport_boarding_security_config enable row level security;
revoke all on private.transport_boarding_security_config from public, anon, authenticated;

-- PostgreSQL cannot change a table-returning RPC's OUT-column contract with
-- CREATE OR REPLACE, so replace these functions transactionally.
drop function if exists public.verify_transport_boarding_token(uuid, text);
drop function if exists public.confirm_transport_boarding(uuid, text);

-- Internal helper serializes all attempts for one driver in one transaction.
-- It returns rather than raises after recording a failure, so the counter commits.
create or replace function private.transport_boarding_attempt_gate(
  p_driver_user_id uuid,
  p_departure_id uuid,
  p_record_failure boolean default false,
  p_enforce_cooldown boolean default true
) returns table (response_code text, retry_after_seconds integer, failed_attempts integer)
language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_limit integer;
  v_window integer;
  v_cooldown integer;
  v_attempt private.transport_boarding_verification_attempts%rowtype;
  v_total integer;
  v_cooldown_until timestamptz;
begin
  if auth.uid() is null or auth.uid() <> p_driver_user_id
     or not public.current_user_has_role('driver')
     or public.current_account_is_restricted()
     or not exists (select 1 from public.profiles p where p.id = auth.uid() and p.account_status = 'active')
     or not coalesce((
       select da.status = 'approved' from public.driver_applications da
       where da.user_id = auth.uid() order by da.created_at desc limit 1
     ), false)
     or not exists (select 1 from public.transport_departures d where d.id = p_departure_id and d.driver_user_id = auth.uid() and d.status = 'boarding') then
    return query select 'UNAUTHORIZED'::text, 0, 0;
    return;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_driver_user_id::text, 0));
  select c.max_failed_attempts, c.window_seconds, c.cooldown_seconds
    into v_limit, v_window, v_cooldown
  from private.transport_boarding_security_config c where c.singleton;

  delete from private.transport_boarding_verification_attempts a
    where a.driver_user_id = p_driver_user_id
      and a.updated_at < v_now - interval '30 days'
      and (a.cooldown_until is null or a.cooldown_until <= v_now);

  if p_record_failure then
    insert into private.transport_boarding_verification_attempts(driver_user_id, departure_id)
    values (p_driver_user_id, p_departure_id)
    on conflict (driver_user_id, departure_id) do nothing;
  end if;
  select a.* into v_attempt from private.transport_boarding_verification_attempts a
    where a.driver_user_id = p_driver_user_id and a.departure_id = p_departure_id for update;
  if not found then
    return query select 'READY'::text, 0, 0;
    return;
  end if;

  if p_enforce_cooldown then
    select max(a.cooldown_until) into v_cooldown_until
    from private.transport_boarding_verification_attempts a
    where a.driver_user_id = p_driver_user_id and a.cooldown_until > v_now;
    if v_cooldown_until is not null then
      return query select 'RATE_LIMITED'::text, greatest(1, ceil(extract(epoch from (v_cooldown_until - v_now)))::integer),
        coalesce(v_attempt.failed_attempt_count, 0);
      return;
    end if;
  end if;

  if v_attempt.cooldown_until is not null and v_attempt.cooldown_until <= v_now
     or v_attempt.window_started_at <= v_now - make_interval(secs => v_window) then
    update private.transport_boarding_verification_attempts a
      set failed_attempt_count = 0, window_started_at = v_now, cooldown_until = null, updated_at = v_now
      where a.driver_user_id = p_driver_user_id and a.departure_id = p_departure_id;
    v_attempt.failed_attempt_count := 0;
  end if;

  if not p_record_failure then
    return query select 'READY'::text, 0, v_attempt.failed_attempt_count;
    return;
  end if;

  update private.transport_boarding_verification_attempts a
    set failed_attempt_count = a.failed_attempt_count + 1,
        last_failed_at = v_now,
        window_started_at = case when a.window_started_at <= v_now - make_interval(secs => v_window) then v_now else a.window_started_at end,
        cooldown_until = null,
        updated_at = v_now
    where a.driver_user_id = p_driver_user_id and a.departure_id = p_departure_id
    returning a.* into v_attempt;

  select count(*)::integer into v_total
  from private.transport_boarding_verification_attempts a
  where a.driver_user_id = p_driver_user_id and a.last_failed_at > v_now - make_interval(secs => v_window);

  if v_total >= v_limit then
    update private.transport_boarding_verification_attempts a
      set cooldown_until = v_now + make_interval(secs => v_cooldown), updated_at = v_now
      where a.driver_user_id = p_driver_user_id and a.departure_id = p_departure_id;
    insert into public.audit_logs(actor_id, subject_user_id, action, details)
      values (p_driver_user_id, p_driver_user_id, 'transport.boarding_verification_rate_limited',
        jsonb_build_object('departure_id', p_departure_id, 'failed_attempts', v_total, 'cooldown_seconds', v_cooldown));
    return query select 'RATE_LIMITED'::text, v_cooldown, v_total;
  else
    return query select 'INVALID_CODE'::text, 0, v_total;
  end if;
end;
$$;

create or replace function public.get_transport_boarding_verification_status(p_departure_id uuid)
returns table (response_code text, retry_after_seconds integer)
language plpgsql security definer set search_path = '' as $$
declare v_gate record;
begin
  select * into v_gate from private.transport_boarding_attempt_gate(auth.uid(), p_departure_id, false);
  if v_gate.response_code = 'UNAUTHORIZED' then
    return query select 'UNAUTHORIZED'::text, 0;
  elsif v_gate.response_code = 'RATE_LIMITED' then
    return query select 'RATE_LIMITED'::text, v_gate.retry_after_seconds;
  else
    return query select 'READY'::text, 0;
  end if;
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
  if (v_booking.status <> 'confirmed' or v_booking.journey_status <> 'not_boarded'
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
  if v_booking.status <> 'confirmed' or v_booking.journey_status <> 'not_boarded' then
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

-- The legacy booking-reference RPC directly boarded passengers and bypassed
-- payment, four-digit token, and attempt-limit checks. No current UI flow uses it.
revoke all on function public.verify_transport_booking_code(text) from public, anon, authenticated;
revoke all on function private.transport_boarding_attempt_gate(uuid, uuid, boolean, boolean) from public, anon, authenticated;
revoke all on function public.get_transport_boarding_verification_status(uuid) from public, anon;
revoke all on function public.verify_transport_boarding_token(uuid, text) from public, anon;
revoke all on function public.confirm_transport_boarding(uuid, text) from public, anon;
grant execute on function public.get_transport_boarding_verification_status(uuid) to authenticated;
grant execute on function public.verify_transport_boarding_token(uuid, text) to authenticated;
grant execute on function public.confirm_transport_boarding(uuid, text) to authenticated;

-- Remove stale inactive counters only when a later gate request touches them;
-- active cooldowns and recent windows are never removed by this policy.
comment on table private.transport_boarding_verification_attempts is
  'Private driver-wide rolling-window state for boarding verification. Rows older than 30 days and with no active cooldown may be pruned by a privileged maintenance job.';

commit;

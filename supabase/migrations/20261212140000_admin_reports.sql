-- Permission-scoped aggregate reporting over existing SureSeat records.
-- The function returns no personal identifiers or raw payment records.
create function public.admin_transport_reports(p_from date, p_to date)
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
      select 'payments'::text, 'Verified trip and subscription payments'::text,
             count(*)::bigint, coalesce(sum(pay.amount_minor), 0)::bigint
      from (
        select p.amount_minor from public.transport_payment_attempts p
        where p.status = 'succeeded' and p.verified_at >= p_from::timestamptz and p.verified_at < (p_to + 1)::timestamptz
        union all
        select p.amount_minor from public.transport_subscription_payment_attempts p
        where p.status = 'succeeded' and p.updated_at >= p_from::timestamptz and p.updated_at < (p_to + 1)::timestamptz
      ) pay;
  end if;
  if public.current_user_has_permission('reports.read') or public.current_user_has_permission('subscriptions.read') then
    return query select 'subscriptions'::text, 'Subscription purchases · ' || s.status, count(*)::bigint, null::bigint
      from public.transport_subscriptions s
      where s.created_at >= p_from::timestamptz and s.created_at < (p_to + 1)::timestamptz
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

revoke all on function public.admin_transport_reports(date, date) from public, anon;
grant execute on function public.admin_transport_reports(date, date) to authenticated;

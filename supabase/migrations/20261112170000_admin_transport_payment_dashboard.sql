begin;

-- Exposes aggregate Paystack attempt counts only. Payment references, amounts,
-- passenger IDs, and checkout URLs remain inaccessible to authenticated clients.
create function public.admin_transport_payment_dashboard_summary()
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
  from public.transport_payment_attempts a;
end;
$$;

revoke all on function public.admin_transport_payment_dashboard_summary() from public, anon;
grant execute on function public.admin_transport_payment_dashboard_summary() to authenticated;

commit;

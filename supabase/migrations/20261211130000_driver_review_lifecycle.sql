begin;

alter table public.driver_applications
  add column if not exists rejection_reason text;

alter table public.transport_notifications
  drop constraint if exists transport_notifications_event_type_check;
alter table public.transport_notifications
  add constraint transport_notifications_event_type_check check (event_type in (
    'booking_confirmed', 'booking_cancelled', 'booking_expired',
    'boarding_verified', 'completion_requested', 'journey_completed',
    'departure_updated', 'departure_cancelled', 'support_request_created',
    'support_request_replied', 'driver_application_approved', 'driver_application_rejected'
  ));

-- Applicants can see their own selected route after rejection so they can
-- review details and submit a corrected application. This remains read-only.
create or replace function public.list_my_transport_route_preferences()
returns table (route_id uuid, route_name text, via text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_latest_application_status text;
begin
  if auth.uid() is null then raise exception 'Authentication required.' using errcode = '28000'; end if;
  select da.status into v_latest_application_status
  from public.driver_applications da where da.user_id = auth.uid()
  order by da.created_at desc limit 1;
  if v_latest_application_status is null
     or v_latest_application_status not in ('pending', 'approved', 'rejected')
     or (v_latest_application_status = 'approved' and not public.current_user_has_role('driver')) then
    raise exception 'A Driver application is required.' using errcode = '42501';
  end if;
  return query
  select r.id, r.name, r.via
  from public.driver_transport_route_preferences pref
  join public.transport_routes r on r.id = pref.route_id and r.status in ('published', 'archived')
  where pref.driver_user_id = auth.uid()
  order by r.name, r.via;
end;
$$;

create or replace function public.review_driver_application_with_reason(
  p_application_id uuid,
  p_approved boolean,
  p_rejection_reason text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid;
  v_status text;
  v_reason text := nullif(btrim(p_rejection_reason), '');
begin
  if auth.uid() is null or not (
    public.current_user_has_role('administrator')
    or public.current_user_has_role('super_admin')
    or public.current_user_has_permission('drivers.approve')
  ) then
    raise exception 'You do not have permission to review Driver applications.' using errcode = '42501';
  end if;
  if not p_approved and (v_reason is null or length(v_reason) > 1000) then
    raise exception 'Enter a rejection reason of 1 to 1000 characters.' using errcode = '22023';
  end if;

  select user_id, status into v_user_id, v_status
  from public.driver_applications where id = p_application_id for update;
  if not found then raise exception 'The Driver application was not found.' using errcode = 'P0002'; end if;
  if v_user_id = auth.uid() then raise exception 'You cannot review your own Driver application.' using errcode = '42501'; end if;
  if v_status <> 'pending' then raise exception 'Only pending Driver applications can be reviewed.' using errcode = '23514'; end if;
  if p_approved and (
    select count(distinct document_type) from public.driver_application_documents
    where application_id = p_application_id and user_id = v_user_id
  ) <> 5 then
    raise exception 'All five required Driver documents must be submitted before approval.' using errcode = '23514';
  end if;

  update public.driver_applications
  set status = case when p_approved then 'approved' else 'rejected' end,
      rejection_reason = case when p_approved then null else v_reason end,
      reviewed_by = auth.uid(), reviewed_at = now()
  where id = p_application_id;

  if p_approved then
    insert into public.user_roles (user_id, role, granted_by)
    values (v_user_id, 'driver', auth.uid()) on conflict (user_id, role) do nothing;
  end if;

  perform public.write_audit_log(
    case when p_approved then 'driver_application.approved' else 'driver_application.rejected' end,
    v_user_id,
    jsonb_build_object('application_id', p_application_id, 'rejection_reason', v_reason)
  );

  insert into public.transport_notifications (recipient_user_id, source_key, event_type, title, message)
  values (
    v_user_id,
    'driver-application-review:' || p_application_id,
    case when p_approved then 'driver_application_approved' else 'driver_application_rejected' end,
    case when p_approved then 'Driver application approved' else 'Driver application decision' end,
    case when p_approved then 'Your Driver application is approved. Driver operations are now available.'
      else 'Your Driver application was not approved. Sign in to review the decision and next steps.' end
  ) on conflict (source_key) do nothing;
end;
$$;

-- Keep the prior RPC name for compatible callers. A rejection through the old
-- signature now fails closed because it cannot supply the required reason.
create or replace function public.review_driver_application(
  p_application_id uuid,
  p_approved boolean
)
returns void
language sql
security definer
set search_path = ''
as $$
  select public.review_driver_application_with_reason(p_application_id, p_approved, null);
$$;

revoke all on function public.review_driver_application_with_reason(uuid, boolean, text) from public, anon;
revoke all on function public.review_driver_application(uuid, boolean) from public, anon;
grant execute on function public.review_driver_application_with_reason(uuid, boolean, text) to authenticated;
grant execute on function public.review_driver_application(uuid, boolean) to authenticated;

commit;

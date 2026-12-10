begin;

create or replace function public.set_my_transport_route_preferences(p_route_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_route_ids uuid[] := coalesce(p_route_ids, '{}'::uuid[]);
  v_distinct_count integer;
  v_latest_application_status text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.' using errcode = '28000';
  end if;

  select da.status into v_latest_application_status
  from public.driver_applications da
  where da.user_id = auth.uid()
  order by da.created_at desc
  limit 1;

  if not exists (select 1 from public.profiles p where p.id = auth.uid() and p.account_status = 'active')
     or v_latest_application_status is null
     or v_latest_application_status not in ('pending', 'approved')
     or (v_latest_application_status = 'approved' and not public.current_user_has_role('driver')) then
    raise exception 'An active pending or approved Driver application is required to set route preferences.'
      using errcode = '42501';
  end if;
  if cardinality(v_route_ids) > 20 then
    raise exception 'Choose no more than 20 routes.' using errcode = '22023';
  end if;
  if cardinality(v_route_ids) < 1 then
    raise exception 'Choose at least one published route.' using errcode = '22023';
  end if;

  select count(distinct route_id) into v_distinct_count
  from unnest(v_route_ids) as requested(route_id);
  if v_distinct_count <> cardinality(v_route_ids) then
    raise exception 'Remove duplicate route selections.' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(v_route_ids) as requested(route_id)
    where requested.route_id is null or not exists (
      select 1 from public.transport_routes r
      where r.id = requested.route_id and r.status = 'published'
    )
  ) then
    raise exception 'Every selected route must be published and available.' using errcode = '23514';
  end if;

  perform pg_advisory_xact_lock(hashtext('sureseat-driver-route-preferences'), hashtext(auth.uid()::text));
  delete from public.driver_transport_route_preferences where driver_user_id = auth.uid();
  insert into public.driver_transport_route_preferences (driver_user_id, route_id)
  select auth.uid(), requested.route_id
  from unnest(v_route_ids) as requested(route_id);
  perform public.write_audit_log(
    'driver.transport_route_preferences_updated', auth.uid(),
    jsonb_build_object('route_ids', to_jsonb(v_route_ids))
  );
end;
$$;

revoke all on function public.set_my_transport_route_preferences(uuid[]) from public, anon;
grant execute on function public.set_my_transport_route_preferences(uuid[]) to authenticated;

commit;

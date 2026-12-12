-- Audited management RPCs for the existing staff and department tables.
-- This migration intentionally creates no new tables and grants no direct
-- table access beyond the current policies.
create or replace function public.set_admin_department(
  p_department_id uuid,
  p_name text,
  p_description text,
  p_active boolean,
  p_permission_codes text[]
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_action text;
begin
  if not (public.current_user_has_role('super_admin') or public.current_user_has_permission('departments.manage')) then
    raise exception 'Permission to manage departments is required.' using errcode = '42501';
  end if;
  if p_name is null or length(btrim(p_name)) not between 2 and 80
     or p_description is null or length(p_description) > 500 or p_active is null
     or p_permission_codes is null then
    raise exception 'Department details are invalid.' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(p_permission_codes) as requested(code)
    left join public.staff_permissions sp on sp.permission_code = requested.code
    where sp.permission_code is null or requested.code like 'platform.%'
  ) then raise exception 'A selected department permission is invalid.' using errcode = '22023'; end if;

  if p_department_id is null then
    insert into public.departments(name, description, active, created_by)
    values (btrim(p_name), btrim(p_description), p_active, auth.uid()) returning id into v_id;
    v_action := 'department.created';
  else
    update public.departments set name = btrim(p_name), description = btrim(p_description), active = p_active,
      updated_at = now()
    where id = p_department_id returning id into v_id;
    if v_id is null then raise exception 'Department not found.' using errcode = 'P0002'; end if;
    v_action := 'department.updated';
  end if;

  delete from public.department_permissions where department_id = v_id;
  insert into public.department_permissions(department_id, permission_code, granted_by)
  select v_id, permission_code, auth.uid()
  from (select distinct unnest(p_permission_codes) permission_code) selected;
  perform public.write_audit_log(v_action, null, jsonb_build_object(
    'department_id', v_id, 'name', btrim(p_name), 'active', p_active,
    'permission_codes', to_jsonb(p_permission_codes)
  ));
  return v_id;
end;
$$;

create or replace function public.set_staff_department_assignment(
  p_staff_user_id uuid, p_department_id uuid, p_assigned boolean
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not (public.current_user_has_role('super_admin') or public.current_user_has_permission('staff.manage')) then
    raise exception 'Permission to manage staff is required.' using errcode = '42501';
  end if;
  if p_staff_user_id is null or p_department_id is null or p_assigned is null
     or p_staff_user_id = auth.uid() then
    raise exception 'The staff department assignment is invalid.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.user_roles where user_id = p_staff_user_id and role in ('staff','administrator','department_admin')) then
    raise exception 'The target account is not a staff member.' using errcode = '23514';
  end if;
  if p_assigned then
    if not exists (select 1 from public.departments where id = p_department_id and active) then
      raise exception 'The department is unavailable.' using errcode = '23514';
    end if;
    insert into public.staff_department_assignments(staff_user_id, department_id, assigned_by)
    values (p_staff_user_id, p_department_id, auth.uid()) on conflict do nothing;
  else
    delete from public.staff_department_assignments where staff_user_id = p_staff_user_id and department_id = p_department_id;
  end if;
  perform public.write_audit_log(case when p_assigned then 'access.department_assigned' else 'access.department_unassigned' end,
    p_staff_user_id, jsonb_build_object('department_id', p_department_id));
end;
$$;

create or replace function public.revoke_staff_access(p_user_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not (public.current_user_has_role('super_admin') or public.current_user_has_permission('staff.manage')) then
    raise exception 'Permission to manage staff is required.' using errcode = '42501';
  end if;
  if p_user_id is null or p_user_id = auth.uid() then
    raise exception 'You cannot revoke your own access.' using errcode = '42501';
  end if;
  if exists (select 1 from public.user_roles where user_id = p_user_id and role = 'super_admin') then
    raise exception 'Super Admin access must be managed through a separate protected process.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.user_roles where user_id = p_user_id and role in ('staff','administrator','department_admin')) then
    raise exception 'The target account is not a staff member.' using errcode = '23514';
  end if;
  delete from public.user_roles where user_id = p_user_id and role in ('staff','administrator','department_admin');
  delete from public.staff_permission_assignments where staff_user_id = p_user_id;
  delete from public.staff_department_assignments where staff_user_id = p_user_id;
  update public.staff_access_profiles set status = 'suspended', updated_by = auth.uid(), updated_at = now()
    where user_id = p_user_id;
  perform public.write_audit_log('access.staff_access_revoked', p_user_id, '{}'::jsonb);
end;
$$;

revoke all on function public.set_admin_department(uuid, text, text, boolean, text[]) from public, anon;
revoke all on function public.set_staff_department_assignment(uuid, uuid, boolean) from public, anon;
revoke all on function public.revoke_staff_access(uuid) from public, anon;
grant execute on function public.set_admin_department(uuid, text, text, boolean, text[]) to authenticated;
grant execute on function public.set_staff_department_assignment(uuid, uuid, boolean) to authenticated;
grant execute on function public.revoke_staff_access(uuid) to authenticated;

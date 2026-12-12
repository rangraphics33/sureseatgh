-- Replace the implicit administrator-wide bypass with explicit grants while
-- preserving current administrator access through auditable legacy grants.
alter table public.user_roles drop constraint user_roles_role_check;
alter table public.user_roles add constraint user_roles_role_check
  check (role in ('super_admin', 'administrator', 'department_admin', 'staff', 'passenger', 'driver'));

alter table public.staff_permissions drop constraint staff_permissions_permission_code_check;
alter table public.staff_permissions add constraint staff_permissions_permission_code_check
  check (permission_code !~ '^platform\.');

alter table public.staff_permission_assignments
  add column if not exists grant_source text not null default 'manual'
    check (grant_source in ('manual', 'department', 'legacy_migration'));

insert into public.staff_permissions (permission_code, description) values
  ('staff.manage', 'Manage staff accounts and invitations'),
  ('departments.manage', 'Manage departments and their access'),
  ('permissions.manage', 'Manage permission assignments'),
  ('refunds.read', 'View refund requests'),
  ('refunds.manage', 'Process authorized refunds'),
  ('operations.manage', 'Manage transport operations')
on conflict (permission_code) do nothing;

-- Existing administrators keep their previously available non-platform work.
insert into public.staff_permission_assignments (staff_user_id, permission_code, granted_by, grant_source)
select ur.user_id, sp.permission_code, ur.user_id, 'legacy_migration'
from public.user_roles ur cross join public.staff_permissions sp
where ur.role = 'administrator'
  and sp.permission_code not like 'platform.%'
on conflict (staff_user_id, permission_code) do nothing;

create table public.departments (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (length(btrim(name)) between 2 and 80),
  description text not null default '',
  active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.department_permissions (
  department_id uuid not null references public.departments(id) on delete cascade,
  permission_code text not null references public.staff_permissions(permission_code) on delete cascade,
  granted_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (department_id, permission_code)
);

create table public.staff_department_assignments (
  staff_user_id uuid not null references auth.users(id) on delete cascade,
  department_id uuid not null references public.departments(id) on delete cascade,
  assigned_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (staff_user_id, department_id)
);

create table public.staff_access_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  job_title text not null default '',
  status text not null default 'active' check (status in ('active', 'suspended')),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

insert into public.departments (name, description) values
 ('Passenger support', 'Passenger account and support operations'),
 ('Driver onboarding', 'Driver applications and onboarding'),
 ('Routes & operations', 'Routes, bookings and transport operations'),
 ('Fleet', 'Vehicle and fleet operations'),
 ('Payments', 'Payment and subscription operations'),
 ('Verification', 'Identity verification reviews'),
 ('Reporting & audit', 'Reports and audit review')
on conflict (name) do nothing;

-- The helper is used by existing RLS policies. A legacy administrator role
-- alone no longer grants access; explicit permissions below do.
create or replace function public.current_user_has_permission(p_permission_code text)
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
    and not exists (select 1 from public.staff_access_profiles sap where sap.user_id = auth.uid() and sap.status = 'suspended')
    and (
      public.current_user_has_role('super_admin')
      or exists (
        select 1 from public.staff_permission_assignments spa
        where spa.staff_user_id = auth.uid() and spa.permission_code = p_permission_code
      )
      or exists (
        select 1 from public.staff_department_assignments sda
        join public.department_permissions dp using (department_id)
        join public.departments d on d.id = dp.department_id
        where sda.staff_user_id = auth.uid() and d.active and dp.permission_code = p_permission_code
      )
    );
$$;

-- Existing policies throughout the migration history still call this helper
-- for a blanket administrator bypass. Authorization now comes from explicit
-- permissions; role membership remains available from user_roles to the app.
create or replace function public.current_user_has_role(p_role text)
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
    and p_role <> 'administrator'
    and exists (select 1 from public.user_roles ur where ur.user_id = auth.uid() and ur.role = p_role);
$$;

create or replace function public.current_account_is_restricted()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select p.account_status = 'restricted'
      or (p.identity_verified_at is null and now() >= p.verification_deadline_at)
    from public.profiles p where p.id = auth.uid()
  ), true) or exists (
    select 1 from public.staff_access_profiles sap
    where sap.user_id = auth.uid() and sap.status = 'suspended'
  );
$$;

-- Preserve access for migrated admins, while subsequent assignments are explicit.
insert into public.staff_access_profiles (user_id)
select user_id from public.user_roles where role in ('administrator', 'staff', 'department_admin')
on conflict (user_id) do nothing;

create or replace function public.set_staff_permission(
  p_staff_user_id uuid, p_permission_code text, p_granted boolean
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not (public.current_user_has_role('super_admin') or public.current_user_has_permission('permissions.manage')) then
    raise exception 'Permission to manage access is required.' using errcode = '42501';
  end if;
  if p_staff_user_id = auth.uid() then
    raise exception 'You cannot change your own permission assignments.' using errcode = '42501';
  end if;
  if p_permission_code like 'platform.%' or not exists (
    select 1 from public.staff_permissions where permission_code = p_permission_code
  ) then raise exception 'The requested permission is not assignable.' using errcode = '22023'; end if;
  if not exists (select 1 from public.user_roles where user_id = p_staff_user_id and role in ('staff','administrator','department_admin')) then
    raise exception 'The target account is not an administrator or staff member.' using errcode = '23514';
  end if;
  if p_granted then
    insert into public.staff_permission_assignments(staff_user_id, permission_code, granted_by, grant_source)
    values (p_staff_user_id, p_permission_code, auth.uid(), 'manual')
    on conflict (staff_user_id, permission_code) do update set granted_by = excluded.granted_by, grant_source = 'manual';
  else
    delete from public.staff_permission_assignments where staff_user_id = p_staff_user_id and permission_code = p_permission_code;
  end if;
  perform public.write_audit_log(case when p_granted then 'access.permission_granted' else 'access.permission_revoked' end,
    p_staff_user_id, jsonb_build_object('permission_code', p_permission_code));
end;
$$;

create or replace function public.bootstrap_first_super_admin(p_user_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtext('sureseat-bootstrap-first-super-admin'));
  if exists (select 1 from public.user_roles where role = 'super_admin') then
    raise exception 'A super administrator has already been bootstrapped.' using errcode = '23505';
  end if;
  if not exists (select 1 from auth.users where id = p_user_id and email_confirmed_at is not null) then
    raise exception 'The target account must exist and have a verified email.' using errcode = '23503';
  end if;
  insert into public.user_roles(user_id, role) values (p_user_id, 'super_admin');
  perform public.write_audit_log('access.bootstrap_super_admin', p_user_id,
    jsonb_build_object('method','one_time_dashboard_bootstrap','email_verified',true));
end;
$$;

alter table public.departments enable row level security;
alter table public.department_permissions enable row level security;
alter table public.staff_department_assignments enable row level security;
alter table public.staff_access_profiles enable row level security;

create policy departments_read_authorized on public.departments for select to authenticated
  using (public.current_user_has_role('super_admin') or public.current_user_has_permission('staff.manage') or public.current_user_has_permission('departments.manage'));
create policy departments_manage_authorized on public.departments for all to authenticated
  using (public.current_user_has_role('super_admin') or public.current_user_has_permission('departments.manage'))
  with check (public.current_user_has_role('super_admin') or public.current_user_has_permission('departments.manage'));
create policy department_permissions_read_authorized on public.department_permissions for select to authenticated
  using (public.current_user_has_role('super_admin') or public.current_user_has_permission('staff.manage') or public.current_user_has_permission('departments.manage'));
create policy department_permissions_manage_authorized on public.department_permissions for all to authenticated
  using (public.current_user_has_role('super_admin') or public.current_user_has_permission('departments.manage'))
  with check (public.current_user_has_role('super_admin') or public.current_user_has_permission('departments.manage'));
create policy staff_department_assignments_read_authorized on public.staff_department_assignments for select to authenticated
  using (public.current_user_has_role('super_admin') or public.current_user_has_permission('staff.manage') or staff_user_id = auth.uid());
create policy staff_department_assignments_manage_authorized on public.staff_department_assignments for all to authenticated
  using (public.current_user_has_role('super_admin') or public.current_user_has_permission('staff.manage'))
  with check (public.current_user_has_role('super_admin') or public.current_user_has_permission('staff.manage'));
create policy staff_access_profiles_read_authorized on public.staff_access_profiles for select to authenticated
  using (public.current_user_has_role('super_admin') or public.current_user_has_permission('staff.manage') or user_id = auth.uid());
create policy staff_access_profiles_manage_authorized on public.staff_access_profiles for all to authenticated
  using (public.current_user_has_role('super_admin') or public.current_user_has_permission('staff.manage'))
  with check (public.current_user_has_role('super_admin') or public.current_user_has_permission('staff.manage'));

create policy staff_roles_read_authorized on public.user_roles for select to authenticated
  using (public.current_user_has_role('super_admin') or public.current_user_has_permission('staff.manage'));
create policy staff_assignments_read_authorized on public.staff_permission_assignments for select to authenticated
  using (public.current_user_has_role('super_admin') or public.current_user_has_permission('staff.manage') or staff_user_id = auth.uid());
create policy staff_invitations_read_authorized on public.admin_invitations for select to authenticated
  using (public.current_user_has_role('super_admin') or public.current_user_has_permission('staff.manage'));

create or replace function public.set_staff_access_status(p_user_id uuid, p_status text, p_job_title text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not (public.current_user_has_role('super_admin') or public.current_user_has_permission('staff.manage')) then
    raise exception 'Permission to manage staff is required.' using errcode = '42501';
  end if;
  if p_user_id = auth.uid() then raise exception 'You cannot suspend your own account.' using errcode = '42501'; end if;
  if p_status not in ('active','suspended') then raise exception 'Invalid staff status.' using errcode = '22023'; end if;
  if not exists (select 1 from public.user_roles where user_id=p_user_id and role in ('staff','administrator','department_admin')) then
    raise exception 'The target is not an authorized staff account.' using errcode = '23514';
  end if;
  insert into public.staff_access_profiles(user_id,status,job_title,updated_by,updated_at)
  values (p_user_id,p_status,coalesce(p_job_title,''),auth.uid(),now())
  on conflict (user_id) do update set status=excluded.status,
    job_title=case when p_job_title is null then public.staff_access_profiles.job_title else excluded.job_title end,
    updated_by=auth.uid(),updated_at=now();
  perform public.write_audit_log('access.staff_status_changed',p_user_id,jsonb_build_object('status',p_status));
end;
$$;

revoke all on function public.set_staff_access_status(uuid,text,text) from public, anon;
grant execute on function public.set_staff_access_status(uuid,text,text) to authenticated;

revoke all on function public.bootstrap_first_super_admin(uuid) from public, anon, authenticated;
grant execute on function public.bootstrap_first_super_admin(uuid) to service_role;
revoke all on function public.set_staff_permission(uuid, text, boolean) from public, anon;
grant execute on function public.set_staff_permission(uuid, text, boolean) to authenticated;

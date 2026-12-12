begin;

-- Return uploaded object paths while atomically clearing only the signed-in
-- applicant's own pending application. The browser removes the private files
-- after this transaction succeeds.
create or replace function public.discard_my_pending_driver_application(
  p_application_id uuid
)
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_paths text[];
  v_status text;
begin
  if v_user_id is null then
    raise exception 'Sign in before clearing an incomplete application.' using errcode = '42501';
  end if;

  select status into v_status
  from public.driver_applications
  where id = p_application_id and user_id = v_user_id
  for update;

  if not found then
    raise exception 'The pending Driver application was not found.' using errcode = 'P0002';
  end if;
  if v_status <> 'pending' then
    raise exception 'Only your pending Driver application can be cleared.' using errcode = '23514';
  end if;

  select coalesce(array_agg(object_path), array[]::text[]) into v_paths
  from public.driver_application_documents
  where application_id = p_application_id and user_id = v_user_id;

  delete from public.driver_applications
  where id = p_application_id and user_id = v_user_id;

  return v_paths;
end;
$$;

revoke all on function public.discard_my_pending_driver_application(uuid) from public, anon;
grant execute on function public.discard_my_pending_driver_application(uuid) to authenticated;

commit;

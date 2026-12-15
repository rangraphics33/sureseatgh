begin;
alter table public.profiles add column driver_started_at timestamptz, add column passenger_enrolled_at timestamptz;
create or replace function public.handle_new_auth_user() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 insert into public.profiles(id,full_name,verification_deadline_at)
 values(new.id,nullif(btrim(new.raw_user_meta_data->>'full_name'),''),coalesce(new.created_at,now())+interval '5 days');
 return new;
end $$;

create function public.customer_contact_guard() returns trigger language plpgsql set search_path='' as $$
begin
 if new.phone is distinct from old.phone or new.full_name is distinct from old.full_name then
  new.phone := regexp_replace(new.phone,'[ ().-]','','g');
  if new.phone ~ '^0[235][0-9]{8}$' then new.phone := '+233'||substr(new.phone,2); end if;
  if new.phone is null or new.phone !~ '^\+233[235][0-9]{8}$' then raise exception 'Enter a Ghana phone number'; end if;
  new.full_name := regexp_replace(btrim(new.full_name),'[[:space:]]+',' ','g');
  if new.full_name is null or new.full_name !~ '^[^ ]+ .+' or length(new.full_name)>120 then raise exception 'First and last names required'; end if;
  if auth.uid()=new.id and old.phone is not null and new.phone is distinct from old.phone
    and not exists(select from jsonb_array_elements(auth.jwt()->'amr') a where (a->>'timestamp')::bigint > extract(epoch from now())-900 and a->>'method' in ('password','oauth','otp','totp')) then
    raise exception 'Sign in again to change your number';
  end if;
 end if;
 return new;
end $$;
create trigger customer_contact_guard before update of phone,full_name on public.profiles for each row execute function public.customer_contact_guard();

create function public.enroll_transport(p_service text,p_first text,p_last text,p_phone text)
returns void language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid();
begin
 if uid is null or p_service is null or p_service not in ('passenger','driver','profile') or
 coalesce(btrim(p_first),'')='' or coalesce(btrim(p_last),'')='' or p_phone is null or p_phone !~ '^\+233[235][0-9]{8}$'
 or not exists(select from auth.users u where u.id=uid and u.email_confirmed_at is not null and u.email is not null)
 or exists(select from public.user_roles r where r.user_id=uid and r.role not in ('passenger','driver'))
 then raise exception 'Check your verified account and contact details' using errcode='42501'; end if;
 update public.profiles set full_name=btrim(p_first)||' '||btrim(p_last),phone=p_phone,
 driver_started_at=case when p_service='driver' then coalesce(driver_started_at,now()) else driver_started_at end,
 passenger_enrolled_at=case when p_service='passenger' then coalesce(passenger_enrolled_at,now()) else passenger_enrolled_at end
 where id=uid and account_status='active';
 if not found then raise exception 'Active profile required'; end if;
 if p_service='passenger' then
 insert into public.user_roles(user_id,role) values(uid,'passenger') on conflict(user_id,role) do nothing;
 end if;
end $$;
revoke all on function public.enroll_transport(text,text,text,text) from public,anon;
grant execute on function public.enroll_transport(text,text,text,text) to authenticated;

create function public.transport_customer(p_user uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('first_name',split_part(p.full_name,' ',1),'last_name',btrim(substr(p.full_name,strpos(p.full_name,' ')+1)),'phone',p.phone,'email',u.email)
 from public.profiles p join auth.users u on u.id=p.id
 where p.id=p_user and u.email_confirmed_at is not null and u.email is not null
 and p.full_name ~ '^[^ ]+ [^ ]' and p.phone ~ '^\+233[235][0-9]{8}$'
 and exists(select from public.user_roles r where r.user_id=p.id and r.role='passenger')
$$;
revoke all on function public.transport_customer(uuid) from public,anon,authenticated;
grant execute on function public.transport_customer(uuid) to service_role;
create function public.require_transport_customer() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if public.transport_customer(new.passenger_user_id) is null then raise exception 'Complete passenger registration before purchase' using errcode='42501'; end if;
 return new;
end $$;
create trigger booking_customer before insert on public.transport_bookings for each row execute function public.require_transport_customer();
create trigger subscription_customer before insert on public.transport_subscriptions for each row execute function public.require_transport_customer();
commit;

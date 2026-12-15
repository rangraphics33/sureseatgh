begin;
-- Require the same assigned, approved driver at the time the row changes.
create function private.control_dropoff() returns trigger language plpgsql security definer set search_path='' as $$
declare d public.transport_departures;
begin
 if new.journey_status in ('completion_requested','completed') and new.journey_status<>old.journey_status then
 select * into strict d from public.transport_departures where id=old.departure_id for update;
 if d.status<>'in_progress' then raise exception 'Wait for departure before requesting drop-off'; end if;
 if new.journey_status='completion_requested' and (old.journey_status<>'boarded' or auth.uid() is distinct from old.passenger_user_id) then raise exception 'Passenger required';end if;
 if new.journey_status='completed' and not (old.journey_status='completion_requested' and auth.uid()=d.driver_user_id and private.work_driver(auth.uid())) and not coalesce(public.current_user_has_role('super_admin'),false) then raise exception 'Assigned driver and request required';end if;
 end if;
 return new;
end $$;
create trigger control_dropoff before update of journey_status on public.transport_bookings for each row execute function private.control_dropoff();

create function public.finish_public_departure(p_departure_id uuid) returns void language plpgsql security definer set search_path='' as $$
begin
 perform from public.transport_departures d where d.id=p_departure_id and d.driver_user_id=auth.uid() and private.work_driver(auth.uid()) and d.status='in_progress' for update;
 if not found then raise exception 'Active assignment required';end if;
 if exists(select from public.transport_bookings b where b.departure_id=p_departure_id and (b.journey_status in ('boarded','completion_requested') or b.status='pending_payment' and b.hold_expires_at>now())) then raise exception 'Resolve outstanding journeys before closing';end if;
 update public.transport_departures set status='completed' where id=p_departure_id;
 insert into public.audit_logs(actor_id,subject_user_id,action,details) values(auth.uid(),auth.uid(),'departure.closed',jsonb_build_object('departure_id',p_departure_id));
end $$;
create function public.resolve_missed_dropoff(bid uuid,reason text) returns void language plpgsql security definer set search_path='' as $$
declare passenger uuid;
begin
 if not coalesce(public.current_user_has_role('super_admin'),false) or length(trim(coalesce(reason,'')))<10 then raise exception 'Administrator and evidence required';end if;
 update public.transport_bookings set status='completed',journey_status='completed',completed_at=now() where id=bid and status='confirmed' and journey_status='boarded' returning passenger_user_id into passenger;
 if not found then raise exception 'Active ride required';end if;
 insert into public.audit_logs(actor_id,subject_user_id,action,details) values(auth.uid(),passenger,'journey.dropoff_exception',jsonb_build_object('booking',bid,'reason',left(reason,400)));
end $$;
create function private.audit_enrollment() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if old.passenger_enrolled_at is distinct from new.passenger_enrolled_at or old.driver_started_at is distinct from new.driver_started_at then
 insert into public.audit_logs(actor_id,subject_user_id,action,details) values(auth.uid(),new.id,'account.enrollment',jsonb_build_object('service',case when old.passenger_enrolled_at is distinct from new.passenger_enrolled_at then 'passenger' else 'driver_application' end));
 end if;
 return new;
end $$;
create trigger audit_enrollment after update of passenger_enrolled_at,driver_started_at on public.profiles for each row execute function private.audit_enrollment();

create table private.work_review(id uuid primary key default gen_random_uuid(),org uuid not null references private.work_org,person uuid not null references auth.users,staff_id text not null,reason text not null,opened timestamptz default now(),resolved timestamptz,decision text,reviewer uuid references auth.users);
create unique index one_work_review on private.work_review(org,person) where resolved is null;
alter table private.work_review enable row level security;
revoke all on private.work_review from public,anon,authenticated;
create function public.work_review(op text,details jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare o uuid; u uuid:=auth.uid();item private.work_review;msg text:=left(trim(details->>'reason'),500); row_id uuid;
begin
 if u is null then raise exception 'Sign in required';end if;
 if op='request' then
 if not coalesce(public.current_user_has_role('passenger'),false) or coalesce(length(msg),0)<5 or nullif(trim(details->>'staff'),'') is null then raise exception 'Staff ID and reason required';end if;
 perform pg_advisory_xact_lock(hashtext(u::text));
 if (select count(*) from private.work_log where actor=u and action='review_request' and created_at>now()-interval '1 hour')>=5 then return '[]'::jsonb;end if;
 select id into o from private.work_org where invite_hash=encode(sha256(convert_to(upper(trim(details->>'code')),'utf8')),'hex') and expires>now() and verified;
 insert into private.work_log(actor,action,org) values(u,'review_request',o);
 if o is not null then insert into private.work_review(org,person,staff_id,reason) values(o,u,upper(trim(details->>'staff')),msg) on conflict do nothing; end if;
 return '[]'::jsonb;
 end if;
 o:=(details->>'org')::uuid;
 if o is null or not private.work_manager(o) then raise exception 'Review access required';end if;
 if op='resolve' then
 if coalesce(length(msg),0)<10 then raise exception 'Record the outcome';end if;
 select * into strict item from private.work_review where org=o and id=(details->>'id')::uuid and resolved is null for update;
 if nullif(trim(details->>'email'),'') is not null then
 if trim(details->>'email')!~'^[^ ,;@[:space:]]+@[^ ,;@[:space:]]+[.][^ ,;@[:space:]]+$' then raise exception 'Invalid email';end if;
 update private.work_staff set email=lower(trim(details->>'email')) where org=o and staff_id=item.staff_id and person is null returning id into row_id;
 if not found then raise exception 'Only unclaimed records can be corrected';end if;
 update private.work_challenge set used=true where staff=row_id;
 end if;
 update private.work_review set resolved=now(),decision=msg,reviewer=u where id=item.id;
 insert into private.work_log(actor,org,action,subject,note) values(u,o,'review_resolution',item.id,msg);
 end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',id,'staff',staff_id,'reason',reason,'opened',opened)) from private.work_review where org=o and resolved is null),'[]'::jsonb);
end $$;
revoke all on function public.finish_public_departure(uuid),public.resolve_missed_dropoff(uuid,text),public.work_review(text,jsonb) from public,anon;
grant execute on function public.finish_public_departure(uuid),public.resolve_missed_dropoff(uuid,text),public.work_review(text,jsonb) to authenticated;
commit;

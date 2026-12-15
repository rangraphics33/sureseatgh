begin;
insert into public.staff_permissions(permission_code,description) values('corporate.manage','Manage all corporate contracts, rosters, billing and dispatch') on conflict do nothing;

-- Dedicated allocations never participate in public route search, capacity or checkout.
create table private.work_enquiry(id uuid primary key default gen_random_uuid(),details jsonb not null,created_at timestamptz default now());
create table private.work_org(id uuid primary key default gen_random_uuid(),name text not null check(length(trim(name)) between 2 and 140),contact text not null,office text not null,verified boolean not null default false,invite_hash text,expires timestamptz,uses int not null default 0);
create table private.work_admin(org uuid references private.work_org,person uuid references auth.users,primary key(org,person));
create table private.work_contract(id uuid primary key default gen_random_uuid(),org uuid not null references private.work_org,package text not null,starts date not null,ends date not null,employee_limit int not null check(employee_limit>0),cutoff int not null check(cutoff between 0 and 10080),amount numeric(14,2) not null check(amount>=0),terms text not null,status text not null default 'draft' check(status in ('draft','active','suspended','ended')),check(ends>=starts),unique(org,id));
create unique index one_live_contract on private.work_contract(org) where status='active';
create table private.work_staff(id uuid primary key default gen_random_uuid(),org uuid not null references private.work_org,staff_id text not null,employee text not null,email text not null,phone text,department text,enabled boolean not null default true,person uuid references auth.users,unique(org,staff_id),unique(org,email),unique(org,person),unique(org,id));
create table private.work_challenge(id uuid primary key default gen_random_uuid(),person uuid not null references auth.users,staff uuid references private.work_staff,hash text,created_at timestamptz not null default now(),used boolean not null default false,tries int not null default 0,invite_hash text);
create index work_claim_limit on private.work_challenge(person,created_at);
create table private.work_run(id uuid primary key default gen_random_uuid(),org uuid not null,contract uuid not null,foreign key(org,contract) references private.work_contract(org,id),route uuid not null references public.transport_routes,stops int[] not null check(cardinality(stops)>=2),direction text not null check(direction in ('outbound','return')),driver uuid not null references auth.users,vehicle uuid not null references public.vehicles,capacity int not null check(capacity between 1 and 200),leaves timestamptz not null,arrives timestamptz not null check(arrives>leaves and arrives-leaves<=interval '1 day'),status text not null default 'scheduled' check(status in ('scheduled','accepted','boarding','in_progress','completed','cancelled')),unique(org,id));
create index run_schedule on private.work_run(org,leaves);
create table private.work_trip(id uuid primary key default gen_random_uuid(),org uuid not null,run uuid not null,staff uuid not null,foreign key(org,staff) references private.work_staff(org,id),foreign key(org,run) references private.work_run(org,id),pickup int not null,dropoff int not null,manual text not null check(manual~'^[0-9]{4}$'),qr text not null default ('QR:'||replace(gen_random_uuid()::text,'-','')||left(replace(gen_random_uuid()::text,'-',''),16)),state text not null default 'reserved' check(state in ('reserved','skipped','boarded','requested','completed','absent')),boarded_at timestamptz,completed_at timestamptz,unique(run,manual),unique(run,staff),unique(qr));
create table private.work_week(staff uuid references private.work_staff,contract uuid references private.work_contract,route uuid references public.transport_routes,direction text not null,at_time time not null,days int[] not null,pickup int not null,dropoff int not null,primary key(staff,direction));
create table private.work_invoice(id uuid primary key default gen_random_uuid(),contract uuid not null references private.work_contract,reference text unique not null,period text not null,due date not null,total numeric(14,2) not null check(total>0),paid numeric(14,2) not null default 0 check(paid>=0 and paid<=total));
create table private.work_log(id bigint generated always as identity,actor uuid,org uuid,action text,subject uuid,note text,created_at timestamptz default now());
create table private.work_gate(driver uuid primary key,failures int default 0,blocked_until timestamptz);
do $$ declare t text; begin
 foreach t in array array['work_enquiry','work_org','work_admin','work_contract','work_staff','work_challenge','work_run','work_trip','work_week','work_invoice','work_log','work_gate'] loop
 execute format('alter table private.%I enable row level security',t);
 execute format('revoke all on private.%I from public,anon,authenticated',t);
 end loop;
end $$;

create function public.work_enquiry(details jsonb) returns void language plpgsql security definer set search_path='' as $$
begin
 if jsonb_typeof(details)<>'object' or length(details::text)>5000 or coalesce(details->>'email','')!~'^[^ @]+@[^ @]+[.][^ @]+$' or length(trim(coalesce(details->>'company','')))<2 or coalesce((details->>'employees')::int,0)<1 then raise exception 'Check company, email and staff count'; end if;
 perform pg_advisory_xact_lock(hashtext(lower(details->>'email')));
 if exists(select from private.work_enquiry e where lower(e.details->>'email')=lower(work_enquiry.details->>'email') and created_at>now()-interval '5 minutes') then return; end if;
 insert into private.work_enquiry(details) values(details);
end $$;
revoke all on function public.work_enquiry(jsonb) from public;
grant execute on function public.work_enquiry(jsonb) to anon,authenticated;

create function private.work_active(o uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from private.work_org g join private.work_contract c on c.org=g.id where g.id=o and g.verified and c.status='active' and (now() at time zone 'Africa/Accra')::date between c.starts and c.ends)
$$;
create function private.work_manager(o uuid) returns boolean language sql stable security definer set search_path='' as $$
 select (coalesce(public.current_user_has_role('super_admin'),false) or coalesce(public.current_user_has_permission('corporate.manage'),false)) or (private.work_active(o) and exists(select from private.work_admin a join public.profiles p on p.id=a.person where a.org=o and a.person=auth.uid() and p.account_status='active'))
$$;
create function private.work_driver(u uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from public.profiles p join public.user_roles r on r.user_id=p.id join public.driver_applications a on a.user_id=p.id where p.id=u and p.account_status='active' and r.role='driver' and a.status='approved')
$$;

-- Only the server sends the challenge. The destination comes from the roster.
create function public.work_challenge(person_id uuid,code text,staff_code text,address text,otp text) returns text language plpgsql security definer set search_path='' as $$
declare s private.work_staff; h text:=encode(sha256(convert_to(upper(trim(code)),'utf8')),'hex'); k uuid:=gen_random_uuid();
begin
 perform pg_advisory_xact_lock(hashtext(person_id::text));
 if (select count(*) from private.work_challenge where person=person_id and created_at>now()-interval '1 hour')>=5 or exists(select from private.work_challenge where person=person_id and created_at>now()-interval '60 seconds') then return null;end if;
 select e.* into s from private.work_org g join private.work_staff e on e.org=g.id
 where g.invite_hash=h and g.expires>now() and private.work_active(g.id) and e.enabled and e.person is null and e.email=lower(trim(address)) and e.staff_id=upper(trim(staff_code))
 and exists(select from public.user_roles r join public.profiles p on p.id=r.user_id where r.user_id=person_id and r.role='passenger' and p.account_status='active') for update of e;
 if s.id is not null and (select count(*) from private.work_challenge where staff=s.id and created_at>now()-interval '1 hour')>=5 then return null; end if;
 update private.work_challenge set used=true where person=person_id;
 insert into private.work_challenge(id,person,staff,hash,invite_hash) values(k,person_id,s.id,encode(sha256(convert_to(k::text||otp,'utf8')),'hex'),h);
 return s.email;
end $$;
revoke all on function public.work_challenge(uuid,text,text,text,text) from public,anon,authenticated;
grant execute on function public.work_challenge(uuid,text,text,text,text) to service_role;
create function public.work_claim(otp text) returns boolean language plpgsql security definer set search_path='' as $$
declare x private.work_challenge; o uuid; cap int;
begin
 if auth.uid() is null or not coalesce(public.current_user_has_role('passenger'),false) then return false;end if;
 select * into x from private.work_challenge where person=auth.uid() and not used and created_at>now()-interval '10 minutes' and tries<5 order by created_at desc limit 1 for update;
 if not found then return false;end if;
 update private.work_challenge set tries=tries+1 where id=x.id;
 if otp is null or otp!~'^[0-9]{6}$' or x.hash<>encode(sha256(convert_to(x.id::text||otp,'utf8')),'hex') then return false;end if;
 select g.id,c.employee_limit into o,cap from private.work_org g join private.work_contract c on c.org=g.id join private.work_staff e on e.org=g.id where e.id=x.staff and e.enabled and e.person is null and c.status='active' and private.work_active(g.id) and g.invite_hash=x.invite_hash and g.expires>now() for update of g,c,e;
 if not found or (select count(*) from private.work_staff where org=o and person is not null and enabled)>=cap or exists(select from private.work_staff where org=o and person=auth.uid()) then return false;end if;
 update private.work_staff set person=auth.uid() where id=x.staff;
 update private.work_challenge set used=true,hash=null where id=x.id;
 update private.work_org set uses=uses+1 where id=o;
 insert into private.work_log(actor,org,action,subject) values(auth.uid(),o,'claim',x.staff);
 return true;
end $$;
revoke all on function public.work_claim(text) from public,anon;
grant execute on function public.work_claim(text) to authenticated;

create function private.work_allocate(who uuid,journey uuid,origin int,destination int,automatic boolean) returns text
language plpgsql security definer set search_path='' as $$
declare r private.work_run; s private.work_staff; c private.work_contract; t private.work_trip; pin text; n int:=0;
begin
 select * into r from private.work_run where id=journey for update;
 select * into s from private.work_staff where id=who and org=r.org and enabled for update;
 select * into c from private.work_contract where id=r.contract and status='active';
 if s.person is null or c.id is null or not private.work_active(r.org) or not exists(select from public.profiles p join public.user_roles u on u.user_id=p.id where u.role='passenger' and p.id=s.person and p.account_status='active' and p.phone is not null and (p.identity_verified_at is not null or p.verification_deadline_at>now())) then return 'Complete account verification or check membership'; end if;
 if r.status not in ('scheduled','accepted') or now()>=r.leaves-make_interval(mins=>c.cutoff) then return 'Scheduling closed';end if;
 if origin is null or destination is null or not(origin=any(r.stops) and destination=any(r.stops)) or array_position(r.stops,origin)>=array_position(r.stops,destination) then return 'Choose ordered stops';end if;
 select * into t from private.work_trip where run=r.id and staff=s.id;
 if automatic and t.id is not null then return 'Already scheduled or skipped';end if;
 if exists(select from private.work_trip b join private.work_run d on d.id=b.run where b.staff=who and b.run<>journey and b.state in ('reserved','boarded','requested') and d.status<>'cancelled' and tstzrange(d.leaves,d.arrives) && tstzrange(r.leaves,r.arrives)) then return 'Overlapping commute';end if;
 if (select count(*) from private.work_trip where run=r.id and state='reserved' and staff<>s.id)>=least(r.capacity,coalesce((select seating_capacity from public.vehicles where id=r.vehicle and status='active'),0)) then return 'Full · choose another departure';end if;
 loop
 pin:=lpad(((('x'||left(replace(gen_random_uuid()::text,'-',''),7))::bit(28)::int)%10000)::text,4,'0');
 exit when not exists(select from private.work_trip where run=r.id and manual=pin);
 n:=n+1;if n>100 then raise exception 'Retry reservation';end if;
 end loop;
 insert into private.work_trip(org,staff,run,pickup,dropoff,manual) values(r.org,s.id,r.id,origin,destination,pin)
 on conflict(run,staff) do update set pickup=excluded.pickup,dropoff=excluded.dropoff,state='reserved',manual=excluded.manual,qr=excluded.qr
 where work_trip.state in ('skipped','reserved');
 return 'Reserved';
end $$;

-- Serialize both public and private dispatch against the same fleet.
create function private.dispatch_conflict() returns trigger language plpgsql security definer set search_path='' as $$
declare u uuid; v uuid; a timestamptz; z timestamptz; corporate boolean:=tg_table_name='work_run';
begin
 if new.status in ('cancelled','completed') then return new;end if;
 if corporate then u:=new.driver;v:=new.vehicle;a:=new.leaves;z:=new.arrives;
 else u:=new.driver_user_id;v:=new.vehicle_id;a:=(new.travel_date+new.departure_time) at time zone 'Africa/Accra';z:=a+interval '2 hours';end if;
 perform pg_advisory_xact_lock(207531);
 if exists(select from private.work_run r where (not corporate or r.id<>new.id) and r.status not in ('completed','cancelled') and (r.vehicle=v or r.driver=u) and tstzrange(a,z)&&tstzrange(r.leaves,r.arrives)) then raise exception 'Crew or vehicle already scheduled';end if;
 if corporate and exists(select from public.transport_departures d where d.status not in ('completed','cancelled') and (d.vehicle_id=v or d.driver_user_id=u) and tstzrange(a,z)&&tstzrange((d.travel_date+d.departure_time) at time zone 'Africa/Accra',((d.travel_date+d.departure_time) at time zone 'Africa/Accra')+interval '2 hours')) then raise exception 'Public assignment conflict';end if;
 return new;
end $$;
create trigger work_dispatch before insert or update of driver,vehicle,leaves,arrives on private.work_run for each row execute function private.dispatch_conflict();
create trigger public_dispatch before insert or update of driver_user_id,vehicle_id,travel_date,departure_time on public.transport_departures for each row execute function private.dispatch_conflict();

create function public.work_action(op text, args jsonb default '{}') returns text language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid();o uuid:=(args->>'org')::uuid;k uuid:=(args->>'id')::uuid;j uuid:=(args->>'run')::uuid;
 root boolean:=(coalesce(public.current_user_has_role('super_admin'),false) or coalesce(public.current_user_has_permission('corporate.manage'),false));item jsonb;r private.work_run;s private.work_staff;c private.work_contract;t private.work_trip;w private.work_week;
 answer text:='Saved';n int:=0;matches int:=0;g private.work_gate;v text;st int[];uid uuid;
begin
 if u is null or not exists(select from public.profiles where id=u and account_status='active') then raise exception 'Active account required';end if;
 if op in ('organization','contract','activate','suspend','end','manager','remove_manager','dispatch','reassign','invoice','settle','override') then
 if not root then raise exception 'Restricted operation';end if;
 if op='organization' then
 if (args->>'verified') is distinct from 'yes' then raise exception 'Verify the company before creating it';end if;
 insert into private.work_org(name,contact,office,verified) values(trim(args->>'name'),args->>'contact',args->>'office',(args->>'verified')='yes') returning id into o;
 elsif op='contract' then
 insert into private.work_contract(org,package,starts,ends,employee_limit,cutoff,amount,terms) values(o,args->>'package',(args->>'starts')::date,(args->>'ends')::date,(args->>'limit')::int,(args->>'cutoff')::int,(args->>'amount')::numeric,args->>'terms') returning id into k;
 elsif op in ('activate','suspend','end') then
 update private.work_contract set status=case op when 'activate' then 'active' when 'suspend' then 'suspended' else 'ended' end where id=k and org=o and status<>'ended' and (op<>'activate' or (ends>=current_date and employee_limit>=(select count(*) from private.work_staff where org=o and enabled and person is not null) and exists(select from private.work_org where id=o and verified)));
 if not found then raise exception 'Review contract eligibility';end if;
 elsif op in ('manager','remove_manager') then
 select id into strict uid from auth.users where lower(email)=lower(trim(args->>'email')) and email_confirmed_at is not null;
 if op='manager' then insert into private.work_admin values(o,uid) on conflict do nothing;else delete from private.work_admin where org=o and person=uid;end if;k:=uid;
 elsif op in ('dispatch','reassign') then
 select * into strict c from private.work_contract where org=o and status='active' for update;
 if op='reassign' then select * into strict r from private.work_run where id=k and org=o and contract=c.id and status in ('scheduled','accepted') for update;
 else
 r.route:=(args->>'route')::uuid;r.direction:=args->>'direction';r.leaves:=(args->>'leaves')::timestamp at time zone 'Africa/Accra';r.arrives:=(args->>'arrives')::timestamp at time zone 'Africa/Accra';r.capacity:=(args->>'capacity')::int;
 select array_agg(stop_index order by case when r.direction='return' then -stop_index else stop_index end) into st from public.transport_route_stops where route_id=r.route and stop_index=any(string_to_array(args->>'stops',',')::int[]);
 r.stops:=st;
 end if;
 r.driver:=(args->>'driver')::uuid;r.vehicle:=(args->>'vehicle')::uuid;
 if not private.work_driver(r.driver) or not exists(select from public.vehicles where id=r.vehicle and status='active' and seating_capacity>=r.capacity) or r.leaves<=now() or (r.leaves at time zone 'Africa/Accra')::date not between c.starts and c.ends or (r.arrives at time zone 'Africa/Accra')::date>c.ends then raise exception 'Review driver, vehicle, dates and capacity';end if;
 if op='reassign' then update private.work_run set driver=r.driver,vehicle=r.vehicle,status='scheduled' where id=k;
 else
 insert into private.work_run(org,contract,route,stops,direction,driver,vehicle,capacity,leaves,arrives) values(o,c.id,r.route,r.stops,r.direction,r.driver,r.vehicle,r.capacity,r.leaves,r.arrives) returning id into k;
 for w in select * from private.work_week where contract=c.id and route=r.route and direction=r.direction and at_time=(r.leaves at time zone 'Africa/Accra')::time and extract(isodow from r.leaves at time zone 'Africa/Accra')::int=any(days) order by staff loop
 if private.work_allocate(w.staff,k,w.pickup,w.dropoff,true)='Reserved' then n:=n+1;end if;matches:=matches+1;
 end loop;
 answer:=format('Scheduled · %s of %s recurring requests reserved',n,matches);
 end if;
 elsif op='invoice' then
 insert into private.work_invoice(contract,reference,period,due,total) select id,args->>'reference',args->>'period',(args->>'due')::date,(args->>'total')::numeric from private.work_contract where org=o and id=k;
 elsif op='settle' then
 update private.work_invoice i set paid=paid+(args->>'payment')::numeric where i.id=k and (args->>'payment')::numeric>0 and exists(select from private.work_contract where id=i.contract and org=o);
 if not found then raise exception 'Review invoice';end if;
 elsif op='override' then
 if length(trim(coalesce(args->>'reason','')))<10 then raise exception 'Exception reason required';end if;
 update private.work_trip set state='completed',completed_at=now() where id=k and org=o and state='boarded' and run in (select id from private.work_run where status='in_progress');
 if not found then raise exception 'Active ride required';end if;
 end if;
 elsif op in ('rotate','revoke','import','disable','enable','bulk_disable') then
 if not private.work_manager(o) then raise exception 'Company administrator required';end if;
 perform 1 from private.work_org where id=o for update;
 if op='rotate' then
 answer:=upper(replace(gen_random_uuid()::text,'-',''));
 update private.work_org set invite_hash=encode(sha256(convert_to(answer,'utf8')),'hex'),expires=now()+interval '30 days',uses=0 where id=o;
 elsif op='revoke' then update private.work_org set invite_hash=null,expires=null where id=o;
 elsif op='bulk_disable' then
 if jsonb_array_length(args->'ids') not between 1 and 250 then raise exception 'Select up to 250 records';end if;
 for k in select id from private.work_staff where org=o and id in (select value::uuid from jsonb_array_elements_text(args->'ids')) order by id loop
 perform public.work_action('disable',jsonb_build_object('org',o,'id',k));n:=n+1;
 end loop;
 answer:=format('%s employees suspended',n);
 elsif op='import' then
 if jsonb_array_length(args->'rows')>250 then raise exception 'Batch too large';end if;
 for item in select * from jsonb_array_elements(args->'rows') loop
 matches:=matches+1;
 if coalesce(trim(item->>'staff_id'),'')='' or coalesce(trim(item->>'name'),'')='' or coalesce(trim(item->>'email'),'')!~'^[^ ,;@[:space:]]+@[^ ,;@[:space:]]+[.][^ ,;@[:space:]]+$' or coalesce(item->>'phone','')!~'^(|[+]233[235][0-9]{8})$' then raise exception 'Invalid roster row %',matches; end if;
 insert into private.work_staff(org,staff_id,employee,email,phone,department,enabled) values(o,upper(trim(item->>'staff_id')),trim(item->>'name'),lower(trim(item->>'email')),item->>'phone',item->>'department',coalesce((item->>'enabled')::boolean,true)) on conflict do nothing;
 if found then n:=n+1;end if;
 end loop;
 answer:=format('%s imported · %s unchanged',n,matches-n);
 else
 select * into strict s from private.work_staff where id=k and org=o for update;
 if op='enable' and s.person is not null and not s.enabled and (select count(*) from private.work_staff where org=o and enabled and person is not null)>=coalesce((select employee_limit from private.work_contract where org=o and status='active'),0) then raise exception 'Employee limit reached';end if;
 update private.work_staff set enabled=op='enable' where id=k;
 if op='disable' then
 update private.work_trip set state='skipped' where staff=k and state='reserved';
 delete from private.work_week where staff=k;
 update private.work_challenge set used=true where staff=k;
 end if;
 end if;

 elsif op in ('reserve','weekly','skip','stop_week','ticket','end_trip') then
 if not coalesce(public.current_user_has_role('passenger'),false) then raise exception 'Passenger required';end if;
 select * into strict r from private.work_run where id=j for update;
 o:=r.org;
 select * into strict s from private.work_staff where org=o and person=u for update;
 select * into strict c from private.work_contract where id=r.contract;
 select * into t from private.work_trip where run=j and staff=s.id for update;
 if op='end_trip' then
 if t.state is distinct from 'boarded' or r.status<>'in_progress' then raise exception 'Journey not in progress';end if;
 update private.work_trip set state='requested' where id=t.id;
 elsif op='ticket' then
 if t.state is distinct from 'reserved' or not s.enabled or c.status<>'active' or not private.work_active(o) or r.status not in ('scheduled','accepted','boarding') or now()>=r.arrives then raise exception 'Ticket unavailable';end if;
 return jsonb_build_object('code',t.manual,'qr',t.qr,'reference',t.id,'name',s.employee)::text;
 elsif op='stop_week' then delete from private.work_week where staff=s.id and direction=r.direction;answer:='Recurrence stopped. Skip existing dates individually.';
 elsif op='skip' then
 if t.state is distinct from 'reserved' or r.status not in ('scheduled','accepted') or now()>=r.leaves-make_interval(mins=>c.cutoff) then raise exception 'Skip unavailable';end if;
 update private.work_trip set state='skipped' where id=t.id;answer:='Skipped';
 elsif op='reserve' then answer:=private.work_allocate(s.id,j,(args->>'pickup')::int,(args->>'dropoff')::int,false);
 else
 w.days:=string_to_array(args->>'days',',')::int[];w.pickup:=(args->>'pickup')::int;w.dropoff:=(args->>'dropoff')::int;
 if r.status not in ('scheduled','accepted') or now()>=r.leaves-make_interval(mins=>c.cutoff) or not s.enabled or not private.work_active(o) or c.status<>'active' or coalesce(cardinality(w.days),0)<1 or not w.days<@array[1,2,3,4,5,6,7] or not coalesce(array_position(r.stops,w.pickup)<array_position(r.stops,w.dropoff),false) then raise exception 'Choose valid weekdays and stops';end if;
 insert into private.work_week values(s.id,c.id,r.route,r.direction,(r.leaves at time zone 'Africa/Accra')::time,w.days,w.pickup,w.dropoff)
 on conflict(staff,direction) do update set contract=excluded.contract,route=excluded.route,at_time=excluded.at_time,days=excluded.days,pickup=excluded.pickup,dropoff=excluded.dropoff;
 for k in select id from private.work_run where contract=c.id and route=r.route and direction=r.direction and (leaves at time zone 'Africa/Accra')::time=(r.leaves at time zone 'Africa/Accra')::time and leaves>now() and extract(isodow from leaves at time zone 'Africa/Accra')::int=any(w.days) order by leaves loop
 if private.work_allocate(s.id,k,w.pickup,w.dropoff,true)='Reserved' then n:=n+1;end if;matches:=matches+1;
 end loop;
 answer:=format('%s new reservations across %s departures. Check individual dates for availability.',n,matches);
 end if;k:=j;
 elsif op in ('accept','open','start','verify','board','drop','finish') then
 select * into strict r from private.work_run where id=j and driver=u for update;
 o:=r.org;
 if not private.work_driver(u) then raise exception 'Approved driver required';end if;
 if op not in ('finish','drop') and (not private.work_active(o) or not exists(select from private.work_contract where id=r.contract and status='active') or not exists(select from public.vehicles where id=r.vehicle and status='active' and seating_capacity>=r.capacity) or now()>=r.arrives) then raise exception 'Check assignment';end if;
 if op='accept' and r.status='scheduled' then update private.work_run set status='accepted' where id=j;
 elsif op='open' and r.status='accepted' and now()>=r.leaves-interval '60 minutes' then update private.work_run set status='boarding' where id=j;
 elsif op in ('verify','board') and r.status='boarding' then
 insert into private.work_gate(driver) values(u) on conflict do nothing;
 select * into g from private.work_gate where driver=u for update;
 if g.blocked_until>clock_timestamp() then return 'Too many attempts. Wait five minutes.';end if;
 v:=args->>'token';
 select b.* into t from private.work_trip b join private.work_staff e on e.id=b.staff where b.run=j and b.state='reserved' and e.enabled and e.person is not null and
 exists(select from public.profiles p join public.user_roles ur on ur.user_id=p.id where p.id=e.person and p.account_status='active' and ur.role='passenger')
 and ((v~'^[0-9]{4}$' and b.manual=v) or (v~'^QR:[0-9a-f]{48}$' and b.qr=v)) for update of b,e;
 if not found then
 update private.work_gate set failures=(failures+1)%5,blocked_until=case when failures>=4 then clock_timestamp()+interval '5 minutes' else null end where driver=u;
 return 'Invalid or unavailable credential';
 end if;
 if op='verify' then return (select 'Ready · '||employee||' · '||t.id from private.work_staff where id=t.staff);end if;
 if k is distinct from t.id then return 'Check passenger again';end if;
 update private.work_trip set state='boarded',boarded_at=now() where id=t.id;answer:='Boarding confirmed';
 elsif op='start' and r.status='boarding' and now()>=r.leaves then
 update private.work_trip set state='absent' where run=j and state='reserved';
 update private.work_run set status='in_progress' where id=j;
 elsif op='drop' and r.status='in_progress' then
 update private.work_trip set state='completed',completed_at=now() where id=k and run=j and state='requested';
 if not found then raise exception 'No pending drop-off';end if;
 elsif op='finish' and r.status='in_progress' and not exists(select from private.work_trip where run=j and state in ('boarded','requested')) then
 update private.work_run set status='completed' where id=j;
 else raise exception 'Check the departure time and remaining passengers';end if;
 k:=coalesce(k,j);
 else raise exception 'Unsupported operation';end if;
 insert into private.work_log(actor,org,action,subject,note) values(u,o,op,k,case when op='settle' then args->>'payment' when op='override' then args->>'reason' end);
 return answer;
end $$;
revoke all on function public.work_action(text,jsonb) from public,anon;
grant execute on function public.work_action(text,jsonb) to authenticated;

create function public.work_view(scope text,company uuid default null) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare u uuid:=auth.uid(); root boolean:=(coalesce(public.current_user_has_role('super_admin'),false) or coalesce(public.current_user_has_permission('corporate.manage'),false)); management boolean:=scope='manage';result jsonb;
begin
 if u is null or scope is null or scope not in ('manage','driver','passenger') or not exists(select from public.profiles where id=u and account_status='active') then raise exception 'Sign in required';end if;
 if management and company is not null and not private.work_manager(company) then raise exception 'Company access required';end if;
 if scope='passenger' and not coalesce(public.current_user_has_role('passenger'),false) then raise exception 'Passenger required';end if;
 if scope='driver' and not private.work_driver(u) then raise exception 'Approved driver required';end if;
 select jsonb_build_object('root',root,'companies',(select jsonb_agg(jsonb_build_object('id',g.id,'name',g.name,'office',g.office,'verified',g.verified,'expires',g.expires,'uses',g.uses)) from private.work_org g where
 (management and private.work_manager(g.id)) or (scope='passenger' and exists(select from private.work_staff where person=u and org=g.id and enabled))),
 'events',case when management and root then (select jsonb_agg(e) from (select created_at,action,subject,note from private.work_log where org=company order by id desc limit 200)e) end,
 'enquiries',case when management and root then (select jsonb_agg(details) from private.work_enquiry) end,
 'contracts',case when management then (select jsonb_agg(c) from private.work_contract c where c.org=company) end,
 'invoices',case when management then (select jsonb_agg(i) from private.work_invoice i join private.work_contract c on c.id=i.contract where c.org=company) end,
 'staff',case when management then (select jsonb_agg(jsonb_build_object('id',s.id,'staff_id',s.staff_id,'name',s.employee,'phone',s.phone,'email',s.email,'department',s.department,'enabled',s.enabled,'linked',s.person is not null) order by s.staff_id) from private.work_staff s where s.org=company) end,
 'routes',case when management and root then (select jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'stops',(select string_agg(stop_index||' '||stop_name,', ' order by stop_index) from public.transport_route_stops where route_id=a.id))) from public.transport_routes a where a.status<>'archived') end,
 'drivers',case when management and root then (select jsonb_agg(jsonb_build_object('id',p.id,'name',p.full_name)) from public.profiles p where private.work_driver(p.id)) end,
 'vehicles',case when management and root then (select jsonb_agg(jsonb_build_object('id',v.id,'name',v.registration_number||' · '||v.seating_capacity)) from public.vehicles v where v.status='active') end,
 'runs',(select jsonb_agg(jsonb_build_object('id',r.id,'org',r.org,'company',g.name,'name',a.name,'direction',r.direction,'leaves',r.leaves,'status',r.status,'capacity',r.capacity,'cutoff',c.cutoff,'vehicle',v.registration_number,'driver',p.full_name,
 'stops',(select jsonb_agg(jsonb_build_object('id',z.stop_index,'name',z.stop_name) order by array_position(r.stops,z.stop_index)) from public.transport_route_stops z where z.route_id=r.route and z.stop_index=any(r.stops)),
 'remaining',r.capacity-(select count(*) from private.work_trip b where b.run=r.id and b.state in ('reserved','boarded','requested','completed')),
 'trips',(select jsonb_agg(jsonb_build_object('id',b.id,'pickup',b.pickup,'dropoff',b.dropoff,'state',b.state,'name',e.employee,'department',case when management then e.department end,'boarded',b.boarded_at,'completed',b.completed_at) order by array_position(r.stops,b.pickup),e.employee)
 from private.work_trip b join private.work_staff e on e.id=b.staff where b.run=r.id and (management or scope='driver' or e.person=u))) order by r.leaves)
 from private.work_run r join private.work_org g on g.id=r.org join private.work_contract c on c.id=r.contract join public.transport_routes a on a.id=r.route join public.vehicles v on v.id=r.vehicle join public.profiles p on p.id=r.driver
 where (management and r.org=company) or (scope='driver' and r.driver=u) or (scope='passenger' and exists(select from private.work_staff e where e.person=u and e.org=r.org and ((e.enabled and private.work_active(r.org) and c.status='active' and r.leaves>now() and r.status in ('scheduled','accepted')) or exists(select from private.work_trip b where b.run=r.id and b.staff=e.id)))))
 ) into result;
 return result;
end $$;
revoke all on function public.work_view(text,uuid) from public,anon;
grant execute on function public.work_view(text,uuid) to authenticated;
revoke all on function private.work_allocate(uuid,uuid,int,int,boolean),private.work_active(uuid),private.work_driver(uuid),private.work_manager(uuid) from public,anon,authenticated;
commit;

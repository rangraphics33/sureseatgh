import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
const {PGlite}=await import(process.env.PGLITE_MODULE?pathToFileURL(process.env.PGLITE_MODULE).href:'@electric-sql/pglite')
const db=new PGlite()
const migration=name=>db.exec(readFileSync(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8'))
const value=async sql=>(await db.query(sql)).rows[0]?.v
const id=n=>"'00000000-0000-4000-8000-"+String(n).padStart(12,'0')+"'"
const user=id(1),dep=id(2),booking=id(3),attempt=id(4),qr="'QR:"+ 'a'.repeat(48)+"'"
await db.exec(`create role authenticated;create role anon;create role service_role;create schema private;create schema auth;
create function auth.uid() returns uuid language sql as $$ select current_setting('test.uid')::uuid $$;
set test.uid=${user};
create function current_user_has_role(text) returns boolean language sql as $$ select $1='passenger' or ($1='super_admin' and auth.uid()=${id(9)}) $$;
create function transport_payment_environment() returns text language sql as $$ select 'test'::text $$;
create function private.transport_boarding_attempt_gate(uuid,uuid,boolean,boolean default true) returns table(response_code text,retry_after_seconds integer) language sql as $$ select 'OK'::text,0 $$;
create table profiles(id uuid primary key, full_name text, account_status text default 'active', phone text);
create table transport_departures(id uuid primary key,driver_user_id uuid,route_id uuid,status text,travel_date date);
create table transport_bookings(id uuid primary key,departure_id uuid,passenger_user_id uuid,subscription_id uuid,booking_code text,boarding_token text,boarding_qr_token text,status text,journey_status text,boarded_at timestamptz,pickup_stop_index int,dropoff_stop_index int);
create table transport_route_stops(route_id uuid,stop_index int,stop_name text);
create table transport_subscription_usages(booking_id uuid,subscription_id uuid);
create table transport_payment_attempts(id uuid,booking_id uuid,passenger_user_id uuid,status text,amount_minor bigint,provider_domain text);
create table transport_subscription_payment_attempts(id uuid,subscription_id uuid,passenger_user_id uuid,status text,amount_minor bigint,provider_domain text);
create table transport_refunds(id uuid default gen_random_uuid(),payment_attempt_id uuid,subscription_payment_attempt_id uuid,passenger_user_id uuid,amount_minor bigint,status text,provider_domain text);
create table transport_events(booking_id uuid,departure_id uuid,actor_user_id uuid,event_type text);
create table audit_logs(actor_id uuid,subject_user_id uuid,action text,details jsonb);
insert into profiles values(${user},'Example Passenger');
insert into transport_departures values(${dep},${user},${dep},'boarding',current_date);
insert into transport_bookings values(${booking},${dep},${user},null,'TEST','0042',repeat('a',48),'confirmed','not_boarded',null,0,1);
insert into transport_payment_attempts values(${attempt},${booking},${user},'succeeded',500,'test');`)
await migration('20261215100000_refund_boarding_guard')
const state=()=>value('select my_ticket_state('+booking+') v')
const refund=n=>db.exec("insert into transport_refunds(payment_attempt_id,passenger_user_id,amount_minor,status,provider_domain) values("+attempt+","+user+","+n+",'requested','test')")
const deny=async()=>{
 for(const name of ['token','qr_token'])await assert.rejects(db.query('select get_my_transport_boarding_'+name+'('+booking+')'))
 for(const token of [qr,"'0042'"]) for(const fn of ['verify_transport_boarding_token','confirm_transport_boarding'])assert.equal(await value('select response_code v from '+fn+'('+dep+','+token+')'),'BOOKING_UNAVAILABLE')
}
assert.equal(await value('select get_my_transport_boarding_token('+booking+') v'),'0042')
await refund(100)
assert.equal(await state(),'refund_pending')
await deny()
await db.exec("update transport_refunds set status='failed'")
await deny()
await db.exec("update transport_refunds set status='processed'")
assert.equal(await state(),'boarding')
await refund(400)
await db.exec("update transport_refunds set status='processed'")
assert.equal(await state(),'refunded')
await deny()
await assert.rejects(db.exec("update transport_refunds set status='pending'"))
await db.exec("update transport_payment_attempts set provider_domain='live'")
await deny()
await db.exec("insert into transport_payment_attempts values("+id(7)+","+booking+","+user+",'succeeded',500,'test');update transport_refunds set provider_domain='live'")
assert.equal(await value('select response_code v from confirm_transport_boarding('+dep+','+qr+')'),'BOARDED')
await assert.rejects(refund(1))
console.log('PASS refund, partial, in-flight, replay, domain, driver and passenger guards')
await db.exec(`create table public.staff_permissions(permission_code text primary key,description text);
create function current_user_has_permission(text) returns boolean language sql as $$ select $1='corporate.manage' and auth.uid()='00000000-0000-4000-8000-000000000010'::uuid $$;
create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
insert into auth.users select ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,i||'@example.invalid',now() from generate_series(1,10)i;
insert into profiles(id,full_name) select id,email from auth.users where id<>${user};
alter table profiles add column identity_verified_at timestamptz default now(),add column verification_deadline_at timestamptz;
update profiles set phone='+233241234567';
create table user_roles(user_id uuid,role text);
insert into user_roles values(${user},'passenger'),(${id(8)},'driver'),(${id(6)},'passenger');
create table driver_applications(user_id uuid,status text);
insert into driver_applications values(${id(8)},'approved');
create table vehicles(id uuid primary key,status text,seating_capacity int,registration_number text);
insert into vehicles values(${id(5)},'active',1,'TEST');
create table transport_routes(id uuid primary key,name text,status text);
insert into transport_routes values(${dep},'Example','published');
insert into transport_route_stops values(${dep},0,'A'),(${dep},1,'B');
alter table transport_departures add column departure_time time, add column vehicle_id uuid;
`)
await migration('20261215110000_work_transport')
const login=n=>db.exec("set test.uid="+id(n))
const action=async(op,args={})=>(await db.query('select work_action($1,$2) v',[op,JSON.stringify(args)])).rows[0].v
const snapshot=async(scope,org=null)=>(await db.query('select work_view($1,$2) v',[scope,org])).rows[0].v
await login(9)
await action('organization',{name:'Test',contact:'T',verified:'yes',office:'HQ'})
const org=(await snapshot('manage')).companies[0].id
await action('contract',{org,package:'Day',starts:'2001-01-01',ends:'2099-01-01',limit:10,amount:10,terms:'Test',cutoff:0})
const contract=(await snapshot('manage',org)).contracts[0].id
await action('activate',{id:contract,org})
await action('manager',{org,email:'2@example.invalid'})
await login(2)
await assert.rejects(snapshot('manage',id(7).slice(1,-1)))
await assert.rejects(action('activate',{org,id:contract}))
const code=await action('rotate',{org})
const rows=[1,6].map(n=>({staff_id:'S'+n,email:n+'@example.invalid',name:'Example '+n}))
await action('import',{org,rows})
await action('import',{org,rows})
assert.equal((await snapshot('manage',org)).staff.length,2)
for(const n of [1,6]){
 await login(n)
 await assert.rejects(snapshot('manage',org))
 const email=n+'@example.invalid'
 const challenge=await db.query('select work_challenge(auth.uid(),$1,$2,$3,$4) v',[code,'S'+n,email,'001122'])
 assert.equal(challenge.rows[0].v,email)
 assert.equal(await value("select work_claim('111111') v"),false)
 assert.equal(await value("select work_claim('001122') v"),true)
 assert.equal(await value("select work_claim('001122') v"),false)
}
await login(9)
const assignment={org,driver:id(8).slice(1,-1),vehicle:id(5).slice(1,-1),route:dep.slice(1,-1),capacity:1,direction:'outbound',stops:'0,1',leaves:new Date(Date.now()+1800000).toISOString(),arrives:new Date(Date.now()+5400000).toISOString()}
await action('dispatch',assignment)
await assert.rejects(action('dispatch',assignment))
const run=(await snapshot('manage',org)).runs[0].id
const trip={run,pickup:0,dropoff:1}
await login(1)
await action('weekly',{...trip,days:'1,2,3,4,5,6,7'})
assert.equal((await snapshot('passenger')).runs[0].trips.length,1)
await login(6)
assert.match(await action('reserve',trip),/Full/)
await assert.rejects(action('ticket',trip))
await login(1)
await action('skip',trip)
await assert.rejects(action('ticket',trip))
await login(6)
assert.equal(await action('reserve',trip),'Reserved')
const pass=JSON.parse(await action('ticket',trip))
await assert.rejects(action('accept',trip))
await login(8)
await action('accept',trip)
await action('open',trip)
assert.match(await action('verify',{run,token:pass.code}),/Ready/)
assert.equal(await action('board',{run,token:pass.qr,id:pass.reference}),'Boarding confirmed')
assert.match(await action('verify',{run,token:pass.code}),/Invalid/)
await db.exec("update private.work_run set leaves=now()-interval '1 minute'")
await action('start',{run})
await assert.rejects(action('finish',{run}))
await login(6)
await action('end_trip',{run})
await login(8)
await action('drop',{run,id:pass.reference})
await action('finish',{run})
assert.equal((await snapshot('driver')).runs[0].status,'completed')
console.log('PASS scoped company, invitation, OTP, capacity, skip, recurrence, boarding, drop-off and departure completion')
await db.exec(`alter table profiles add column passenger_enrolled_at timestamptz,add column driver_started_at timestamptz;
alter table transport_bookings add column hold_expires_at timestamptz,add column completed_at timestamptz;
update transport_departures set driver_user_id=${id(8)};
`)
await migration('20261215120000_journey_controls')
await login(1)
await assert.rejects(db.exec("update transport_bookings set journey_status='completion_requested'"))
await db.exec("update transport_departures set status='in_progress';update transport_bookings set journey_status='completion_requested'")
await assert.rejects(db.exec("update transport_bookings set journey_status='completed'"))
await login(8)
await assert.rejects(db.query("select finish_public_departure("+dep+")"))
await db.exec("update transport_bookings set journey_status='completed',status='completed'")
await db.query("select finish_public_departure("+dep+")")
await login(1)
const review=async(op,details)=>(await db.query('select work_review($1,$2) v',[op,JSON.stringify(details)])).rows[0].v
await review('request',{code,staff:'S1',reason:'Check my record'})
await assert.rejects(review('list',{org}))
await login(2)
const queue=await review('list',{org})
assert.equal(queue.length,1)
await assert.rejects(review('resolve',{org,id:queue[0].id,email:'wrong@example.invalid',reason:'Cannot replace claimed email'}))
assert.deepEqual(await review('resolve',{org,id:queue[0].id,reason:'Ownership verified offline'}),[])
console.log('PASS public departure closure, drop-off authorization, exception queue isolation')
await login(10)
assert.equal((await snapshot('manage',org)).root,true)
assert.match(await action('bulk_disable',{org,ids:(await snapshot('manage',org)).staff.map(s=>s.id)}),/2 employees/)
assert.equal((await snapshot('manage',org)).staff.filter(s=>s.enabled).length,0)
await db.query("select work_enquiry($1)",[JSON.stringify({company:'Example',email:'company@example.invalid',employees:'30'})])
console.log('PASS delegated corporate access, bulk suspension and company enquiry')
await db.close()

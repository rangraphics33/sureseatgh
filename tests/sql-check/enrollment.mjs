// Run against an ephemeral PGlite instance, never the hosted service.
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'
const {PGlite}=await import(process.env.PGLITE_MODULE?pathToFileURL(process.env.PGLITE_MODULE).href:'@electric-sql/pglite')
const db=new PGlite()
const uid='00000000-0000-4000-8000-000000000001'
await db.exec(`create role anon;create role authenticated;create role service_role;
create schema auth;
create function auth.uid() returns uuid language sql as $$ select '${uid}'::uuid $$;
create function auth.jwt() returns jsonb language sql as $$ select '{}'::jsonb $$;
create table auth.users(id uuid primary key, email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb,created_at timestamptz);
create table profiles(id uuid primary key,full_name text, phone text,verification_deadline_at timestamptz,account_status text default 'active');
create table user_roles(user_id uuid,role text,unique(user_id,role));
create table transport_bookings(passenger_user_id uuid);
create table transport_subscriptions(passenger_user_id uuid);`)
await db.exec(readFileSync(new URL('../../supabase/migrations/20261215090000_customer_enrollment.sql',import.meta.url),'utf8'))
await db.exec(`create trigger on_signup after insert on auth.users for each row execute function handle_new_auth_user();
insert into auth.users values('${uid}','fixture@example.invalid',null,'{"role":"driver"}',now());`)
const enroll=(role,phone='+233241234567')=>db.query("select enroll_transport($1,'A','B',$2)",[role,phone])
const roles=async()=> (await db.query('select role from user_roles')).rows.map(r=>r.role)
assert.deepEqual(await roles(),[])
await assert.rejects(enroll('passenger'))
await db.exec('update auth.users set email_confirmed_at=now()')
await assert.rejects(enroll('admin'))
await assert.rejects(enroll('passenger','+233000000000'))
await enroll('driver')
assert.deepEqual(await roles(),[])
for(const t of ['transport_bookings','transport_subscriptions'])await assert.rejects(db.exec('insert into '+t+' values(auth.uid())'))
await enroll('passenger')
await enroll('passenger')
assert.deepEqual(await roles(),['passenger'])
await db.exec('insert into transport_bookings values(auth.uid());insert into transport_subscriptions values(auth.uid())')
await assert.rejects(enroll('profile','+233241234568'))
await db.exec(`create function current_user_has_role(text) returns boolean language sql as $$select true$$;
create table transport_departures(id int,status text,travel_date date);
alter table transport_bookings add column id uuid,add column status text,add column journey_status text,add column departure_id int;
update transport_bookings set id=auth.uid(),status='confirmed',journey_status='not_boarded',departure_id=1;
insert into transport_departures values(1,'boarding',current_date);`)
await db.exec(readFileSync(new URL('../../supabase/migrations/20261215091000_ticket_state.sql',import.meta.url),'utf8'))
const state=async()=> (await db.query('select my_ticket_state(auth.uid()) as state')).rows[0].state
assert.equal(await state(),'boarding')
await db.exec("update transport_bookings set journey_status='boarded'")
assert.equal(await state(),'waiting')
await db.exec("update transport_departures set status='in_progress'")
assert.equal(await state(),'in_progress')
await db.exec("update transport_bookings set journey_status='completion_requested'")
assert.equal(await state(),'completion_requested')
await db.exec("update transport_bookings set status='completed'")
assert.equal(await state(),'completed')
await db.exec('set role authenticated')
await assert.rejects(db.query('select transport_customer($1)',[uid]))
await db.close()
console.log('Enrollment and purchase isolation passed')

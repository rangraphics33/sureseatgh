-- Expect true, true, false, false and false as migration owner.
select has_function_privilege('authenticated','public.work_view(text,uuid)','execute'),
has_function_privilege('service_role','public.work_challenge(uuid,text,text,text,text)','execute'),
has_function_privilege('authenticated','public.work_challenge(uuid,text,text,text,text)','execute'),
has_function_privilege('anon','public.work_action(text,jsonb)','execute'),
has_table_privilege('authenticated','private.work_staff','select');
-- Expect zero rows from both.
select relname from pg_class where relnamespace='private'::regnamespace and relname like 'work_%' and relkind='r' and not relrowsecurity;
select r.id from private.work_run r join private.work_trip t on t.run=r.id where t.state in ('reserved','boarded','requested','completed') group by r.id having count(*)>r.capacity;
-- Expect four rows.
select proname from pg_proc where pronamespace='public'::regnamespace and proname in ('get_my_transport_boarding_token','get_my_transport_boarding_qr_token','verify_transport_boarding_token','confirm_transport_boarding') and prosrc like '%private.ticket_funding%';
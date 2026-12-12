# SureSeat local implementation deployment guide

This guide is for the changes prepared in this branch. **Nothing here has been applied to the hosted Supabase project or deployed.** Review the generated migrations and request hosted execution separately.

## Read-only preflight SQL

Run in Supabase SQL Editor before considering any migration. These statements only read catalog state.

```sql
select current_database() as database_name,
       current_setting('transaction_read_only') as transaction_read_only;

select version, name
from supabase_migrations.schema_migrations
order by version;

select c.relname as table_name, c.relrowsecurity as rls_enabled
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
order by c.relname;

select p.proname, pg_get_function_identity_arguments(p.oid) as arguments,
       pg_get_function_result(p.oid) as result_type,
       pg_get_functiondef(p.oid) as definition
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in (
  'list_my_transport_bookings', 'list_my_transport_payment_history',
  'current_user_has_permission', 'set_staff_permission', 'set_staff_access_status'
)
order by p.proname;

select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
from pg_policies where schemaname in ('public', 'storage')
order by schemaname, tablename, policyname;

select n.nspname, c.relname, a.attname,
       has_column_privilege('authenticated', c.oid, a.attname, 'select') as auth_can_select
from pg_attribute a join pg_class c on c.oid = a.attrelid
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'transport_bookings'
  and a.attname in ('id', 'journey_status', 'subscription_id') and a.attnum > 0
order by a.attname;
```

## Local migrations prepared

1. `20261212110000_booking_list_status_contract.sql` — replace the booking-list RPC contract and restore its authenticated-only execute grant.
2. `20261212120000_passenger_payment_history.sql` — add one owner-scoped RPC over the existing trip and subscription payment-attempt tables.

Before running either file, compare the live RPC definitions and verify migration 0 reconciliation. The first migration replaces the existing RPC inside a transaction; its result contract adds `journey_status` and `subscription_id`. The second migration creates only a function and grants no direct table read.

## Apply via SQL Editor only after approval

Copy one migration at a time, in filename order. Review the entire SQL and confirm the target project is the intended development/staging project before clicking **Run**. The SQL is transactional. If the editor reports an error, inspect the resulting catalog before retrying; do not assume that an error means every statement rolled back unless the transaction output confirms it.

After manual SQL Editor application, do not immediately repair the hosted migration ledger. Verify every statement's effects first. The CLI history repair form is `npx supabase migration repair --status applied <version> --remote=uyvnuvukyvfnklpvbscf`; it changes hosted history and is intentionally not run by this implementation. The current reconciliation register does not yet establish a safe batch of repair versions.

## Post-migration verification SQL

```sql
select p.proname, pg_get_function_identity_arguments(p.oid) as arguments,
       pg_get_function_result(p.oid) as result_type
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in (
  'list_my_transport_bookings', 'list_my_transport_payment_history'
);

select has_function_privilege('authenticated', 'public.list_my_transport_bookings(integer,integer)', 'execute') as passenger_booking_rpc,
       has_function_privilege('anon', 'public.list_my_transport_bookings(integer,integer)', 'execute') as anon_booking_rpc,
       has_function_privilege('authenticated', 'public.list_my_transport_payment_history(integer)', 'execute') as passenger_payment_rpc,
       has_function_privilege('anon', 'public.list_my_transport_payment_history(integer)', 'execute') as anon_payment_rpc;

select has_column_privilege('authenticated', 'public.transport_bookings', 'subscription_id', 'select') as direct_subscription_id_read;
```

The last value is expected to remain `false`: the app should use the owner-scoped RPC. Test each RPC with two distinct authenticated passenger JWTs before production use; a service-role test is insufficient for authorization.

## Supabase and app setup

- For local app confirmation callbacks, configure Supabase Auth Site URL as `http://localhost:5173` for the development project and add `http://localhost:5173/**` to its redirect allow list. The app's callback builder keeps localhost as the active origin.
- Use a separate free Supabase project for development/test, with separate Paystack test credentials and separate Edge Function secrets. The current local environment points at the hosted production project, so do not run payment, refund, subscription, invitation or seed-flow tests against it.
- Configure Netlify's production and deploy-preview variables separately. Keep test credentials out of production Netlify context and never use production Paystack records for test entitlements.
- Start the local Supabase stack and integration tests with Docker Desktop running. On Windows, install Docker Desktop, enable WSL 2 integration, launch it, then check `docker version` and `npx supabase start`.

## Edge Function commands (not executed)

Use the development project reference and its own secrets. Example:

```powershell
npx supabase functions deploy initialize-transport-subscription-payment --project-ref <development-project-ref>
npx supabase functions deploy verify-transport-subscription-payment --project-ref <development-project-ref>
npx supabase functions deploy invite-staff --project-ref <development-project-ref>
npx supabase functions deploy send-driver-application-review-email --project-ref <development-project-ref>
```

Do not deploy these to production until the functions and their required secret configuration have been reviewed. The existing deployed `send-test-email` function is not removed by these commands.

## Email and Paystack configuration

Required application-owned secrets vary by function. Email functions expect `RESEND_API_KEY`, `RESEND_FROM_EMAIL` and `APP_BASE_URL`. Paystack functions expect `PAYSTACK_SECRET_KEY`; the webhook also uses `PAYSTACK_WEBHOOK_SECRET`. Supabase supplies `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` to deployed functions. Do not put service-role keys in Vite variables.

Current remote secret names included no `RESEND_FROM_EMAIL`. No secret values or fingerprints are recorded here. Resend sender/domain restrictions and exact test-recipient behavior must be confirmed against the current Resend account before sending invitations to other people.

# Supabase foundation setup

## What this setup does

- Adds the official `@supabase/supabase-js` SDK and a lazy, configuration-validated client helper.
- Keeps the existing preview/API service selection unchanged; no feature creates a Supabase client or changes modes automatically.
- Adds a database migration for identity, roles, staff permissions, invitations, verification, audit records, RLS, and private document buckets.
- Adds a restricted-user support-request table path; the existing preview support form is not connected to it.
- Adds SQL security tests for the Supabase local test runner.

The migration has **not** been applied to the hosted Supabase project. Do not treat the hosted project as configured until the migration is applied and verified.

## Local frontend configuration

Copy the ignored root `.env.local` example values into your local environment as needed. The supplied development configuration uses the project's URL and publishable key. `.env.local` is ignored by Git. Vite variables are public; only a publishable or legacy anon key belongs in the browser. Never use a `service_role`, `sb_secret_*`, database password, or payment secret in a `VITE_` variable.

The Supabase helper is lazy. It reports a clear configuration error from `getSupabaseClient()` if the URL/key is absent or invalid; importing it does not affect preview mode. The app has an explicit Supabase Auth flow, but the example environment defaults it to preview mode until a target project is configured.

## Netlify frontend hosting

`netlify.toml` sets the Vite build command, publishes `dist`, and rewrites client-side routes to `index.html` so direct navigation and refreshes work. Netlify uses Node.js 22.

The frontend builds its Auth callback and password reset links from the origin currently open in the browser. `VITE_APP_ORIGIN` is an optional origin validation/canonical hint; it must be the exact site origin on the Netlify production deploy. Localhost and `127.0.0.1` always keep their own origin, and Netlify deploy previews use their preview hostname. Keep `.env.local` ignored and use the local Vite origin (`http://localhost:8080` by default in this project).

Set frontend variables in Netlify's site environment settings for each deploy context. Preview deployments can retain `VITE_AUTH_MODE=preview` and `VITE_DATA_MODE=preview`. A Supabase-connected staging deployment requires `VITE_AUTH_MODE=supabase`, the project URL, and its publishable key after the database migrations and Auth URL configuration are ready. These `VITE_` values are public; never add service-role or Resend credentials to Netlify frontend variables. Set `APP_BASE_URL`, `RESEND_FROM_EMAIL`, and `RESEND_API_KEY` as Supabase Edge Function secrets instead.

## Apply locally

Prerequisites: install the Supabase CLI and Docker Desktop, then from the project root:

```powershell
npx supabase start
npx supabase db reset
npx supabase test db
```

`db reset` applies local migrations and resets local data. Do not run it against a hosted project.

## Apply to the hosted project

1. Confirm the target Supabase project and take an appropriate database backup.
2. Review `supabase/migrations/20261109150000_auth_access_foundation.sql` and run the local migration/test workflow first.
3. Link the Supabase CLI to the intended project using an interactive/local CLI session; do not commit an access token.
4. Review the migration diff, then apply it using the Supabase CLI (`supabase db push`) only after explicit approval.
5. Verify the migration history, tables, RLS flags/policies, private buckets, and trigger/functions in the Dashboard. This repository does not run remote migrations automatically.

## Dashboard configuration still required

- **Authentication → URL Configuration:** set Site URL to the exact production site origin. Add the exact callback and password reset URLs to Additional Redirect URLs for production, staging, and local development. For the default local Vite server, allow `http://localhost:8080/auth/callback`, `http://localhost:8080/reset-password`, and the matching `http://127.0.0.1:8080` URLs. If using a different local port (for example, 5176), add those exact origins and paths as well. A redirect rejected by Supabase is commonly redirected to the configured Site URL, which can make local OAuth appear to jump to production.
- **Authentication → Providers → Google:** use the OAuth callback URI shown by the Supabase project (typically `https://<project-ref>.supabase.co/auth/v1/callback`) in Google Cloud's Authorized redirect URIs. This provider callback remains the Supabase endpoint; localhost and application URLs belong in Supabase's Additional Redirect URLs.
- **Netlify environment:** set `VITE_APP_ORIGIN` to the production site's exact origin and set the intended `VITE_AUTH_MODE`, Supabase URL, and publishable key for each deploy context. `.env.local` is ignored by Git and only configures the developer's machine.
- **Authentication → Providers:** configure the intended sign-in provider(s), email delivery, confirmation and password rules. Use a production email provider before sending invitations or verification links.
- **Authentication → Security:** configure rate limits, CAPTCHA/bot protection as appropriate, session policies, and password protections.
- **Storage:** verify `identity-documents`, `driver-documents`, and `profile-photos` are private and that the migration's policies are present. Do not enable public access or create public URLs for identity/driver documents.
- **Database → Extensions / Cron:** enable `pg_cron` in the project if supported by the selected plan, then schedule the trusted deadline worker below.
- **API settings:** verify only the public publishable key is used by the browser and keep service-role/secret keys in trusted server environments.
- **Backups and monitoring:** establish backup retention, database alerts, Auth logging, Storage retention, and audit-log retention appropriate to the service.

### Five-day restriction schedule

The database helper `current_account_is_restricted()` checks the deadline against database time on every call, so a delayed schedule does not allow new transactions after the deadline when future transaction policies use the provided guards. The scheduled function persists account status and audit events. After enabling `pg_cron`, schedule it once:

```sql
select cron.schedule(
  'sureseat-verification-deadlines',
  '*/15 * * * *',
  $$select public.restrict_expired_unverified_accounts();$$
);
```

Check `cron.job` for an existing job before scheduling to avoid duplicate schedules, and monitor `cron.job_run_details`. The function is safe to execute repeatedly. Do not call it from a browser.

## First Super Admin bootstrap

After the migration is applied and the intended person has registered and verified their Auth account, an authorized database operator must run the one-time function from the Dashboard SQL Editor with that Auth user UUID:

```sql
select public.bootstrap_first_super_admin('AUTH_USER_UUID');
```

The function refuses to run after a Super Admin already exists and is not executable by `anon` or `authenticated`. Protect the Dashboard account and confirm the target UUID independently. Do not grant the role through browser metadata, client code, or a public signup flow.

## Invitation delivery

The `invite-staff` Edge Function authenticates the caller, invokes the permission-checked database invitation function using that caller's JWT, and sends the one-time acceptance link through Resend. The database stores only the token hash. The recipient must sign in with the invited email before acceptance.

Before deploying the function:

1. Verify a sending domain and sender address with Resend.
2. Set `APP_BASE_URL` to the exact application origin, `RESEND_FROM_EMAIL` to the verified sender, and `RESEND_API_KEY` as Supabase Edge Function secrets. Do not put these values in `VITE_` variables, source files, or this repository.
3. Configure the production and staging application URLs in Supabase Auth URL Configuration.
4. Deploy `invite-staff` only after linking the CLI to the intended project and reviewing the target. Its JWT verification is enabled in `supabase/config.toml`.

The invitation is created before the email provider confirms delivery. If delivery fails, the current link is not returned to the browser; create a new invitation to retry, which revokes/replaces the previous pending invitation. Do not write invitation tokens to application logs or audit details.

## RLS and future SureSeat data

The migration protects only tables it creates. Before connecting bookings, subscriptions, payments, routes, fares, vehicles, or location data to Supabase, add table-specific RLS policies/mutation functions and audit handling. Policies must use the account restriction guards for creation of new bookings/subscriptions, preserve existing paid records, and separately authorize passenger, assigned-driver, staff, administrator, and Super Admin access. Do not rely on React route guards.

## Tests

Run `npx supabase test db` with the local Supabase stack. SQL tests use pgTAP fixtures and verify own-record isolation, assigned staff scopes, administrative access, role escalation resistance, private document access, and trusted deadline enforcement. They are not a substitute for reviewing policies against the live schema.

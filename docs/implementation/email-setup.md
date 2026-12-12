# SureSeat email setup

## Test without a purchased domain

Resend's shared `onboarding@resend.dev` sender is restricted to the email address associated with the Resend account. It is suitable for testing a staff-invitation link to yourself and for confirming the function handles Resend responses. It cannot deliver real staff invitations to arbitrary addresses. For simulated delivery outcomes, Resend documents `delivered@resend.dev`, `bounced@resend.dev` and `complained@resend.dev` as test recipients; these simulate events rather than delivering to a human inbox. See [Resend's test-email guide](https://resend.com/changelog/sending-test-emails).

Add the following Edge Function secrets in the **development Supabase project only**:

- `RESEND_API_KEY` — a Resend API key with email sending access.
- `RESEND_FROM_EMAIL` — for self-testing, `SureSeat Ghana <onboarding@resend.dev>`.
- `APP_BASE_URL` — the app origin that email links should open, such as `http://localhost:5173` for local functions or the Netlify origin for a deployed development site.

These values must be configured separately for each Supabase project. Supabase provides `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` to Edge Functions; never copy the service-role key into Vite or a browser build.

## When you control a domain

Add a domain or sending subdomain to Resend, publish the exact DNS records Resend provides, and wait for it to show verified. Then set `RESEND_FROM_EMAIL` to an address at that verified domain, for example `SureSeat Ghana <no-reply@mail.example.com>`. An inbox purchase is not necessarily needed to send, but DNS control of the domain is required for verification. Resend's current Free plan lists 3,000 emails per month, 100 per day and up to three domains; quotas can change, so confirm them in the account before launch ([current pricing](https://resend.com/pricing)).

## Existing deployed `send-test-email`

Supabase currently reports a deployed function named `send-test-email` (deployed function name `swift-action` in the prior audit output) but this repository has no matching source directory. The CLI function listing exposes deployment metadata, not its source. Its implementation, authorization checks, secrets used and callers therefore remain unverified. Do not remove it. Inspect its source and invocation history in the Supabase Dashboard before deciding whether to keep or replace it.

The repo's invitation and driver decision email functions return a configuration failure when `RESEND_FROM_EMAIL` is missing. No production secret should be changed until the sender/domain restriction and deployment target have been confirmed.

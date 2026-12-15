# SureSeat work travel and boarding release

Local implementation only. No production migration, charge, refund, message or deployment was issued. The current live system still requires the refund guard. Review the three ambiguous dual-role accounts privately using review-dual-accounts.sql. The earlier account audit found one with travel or subscription history. No account was revoked.

## Refund and journey controls

The payment attempts remained successful after a refund. The old getters and driver routines accepted those attempts without checking the separate refund ledger. New checks cover retrieval, QR and PIN preview, confirmation and the boarded transition. Requests, processing and unresolved failures suspend boarding. Rejected requests release temporary holds. Processed amounts accumulate by funding payment and domain. Full refunds remain invalid and partial refunds can retain coverage. A plan hold affects linked journeys. Reconcile failed requests only after independent provider confirmation via reconcile_failed_refund with a documented reason. The refund trigger locks affected booking rows. Active passengers need support review after drop-off. Refunds outside the local ledger require separate reconciliation.

Passenger End Trip requires an active journey. Driver confirmation applies to a single requested drop-off. Departure closure is separate. Super-admin exceptions require evidence. Review assignment and outstanding requests before closing. Test physical QR, leading zeros, screenshots after refunds, parallel refund and boarding, backgrounding and a late provider callback in staging.

## Accounts and corporate service

The shared profile and explicit service enrollment preserve passenger and driver access independently. The new enrollment trigger records service starts. Use Account to switch. Managers use their own identity. /corporate handles enquiries. /company uses server-scoped company and staff operations. Only grant corporate.manage to staff authorized across companies including billing. A company manager requires an active verified organization. Corporate RLS tables in private have no direct client access. work_view, work_action, work_review, work_claim and work_enquiry provide the application interface. work_challenge is service-only.

Contracts have terms, dates, amount, employee limits and a cutoff. Schedule routes by ordered stop indices and Accra times. Dedicated runs never consume public seats or create Paystack attempts. Return stops reverse direction. Confirm the two-hour public dispatch conflict window because the personal departure schema lacks arrival times. A weekly preference per direction covers the same route and time. Existing matching departures and new dispatches get capacity checks. Skip dates individually. Stopping recurrence preserves dated reservations. Public and corporate trips are distinct sections of the same workspace.

Upload CSV or a plain first XLSX worksheet with text identifiers. Map columns, review errors and confirm batches of 200. Existing identifiers and contacts are skipped, never overwritten. Rotating invitation codes expire after 30 days. Employee claims require a trusted roster email and a single-use ten-minute code. HR must verify corrections to unclaimed records. Managers cannot use exception review to bypass verification. Bulk suspension skips outstanding reservations. Attendance exports measure transport only. Record invoices and payments manually. No automatic company billing.

Drivers accept a departure, open boarding and confirm each verified rider. Starting records remaining reservations as absent. Confirm requested drop-offs while parked and close the run only after resolving active passengers. Mobile supports the camera. Web company check-in uses keyboard scanner input or manual code. Personal and company status refresh depends on connectivity. Polling is not instantaneous.

## Staging and recovery

Use an isolated copy with migrations through 20261214180000_payment_environment.sql. Back up grants, schema, functions and records. As migration owner with public, private and auth access, apply missing versions in order.

1. 20261215090000_customer_enrollment.sql
2. 20261215091000_ticket_state.sql
3. 20261215100000_refund_boarding_guard.sql
4. 20261215110000_work_transport.sql
5. 20261215120000_journey_controls.sql

Run docs/verify-work-release.sql. The reduced PGlite tests in tests/sql-check/operations.mjs cover refunds, subscription-independent personal checks, membership, capacity, assignment conflicts, ticket replay, company isolation, attendance, bulk suspension and approval exceptions. They do not establish hosted compatibility. Restore prior compatible clients and function definitions only after stopping affected writes. Retain the refund guard, verification and webhook services, financial history, audit events, reservations and roster links. Prefer forward repairs over dropping populated tables.

## Manual release checks

- Supabase. Stage the migrations and deploy work-email-code with JWT checks. Review permission assignments and policies. If the earlier payment update is pending also deploy initialize-transport-payment, initialize-transport-subscription-payment and verify-transport-payment.
- Resend. Set WORK_FROM_EMAIL to an authorized sender and reuse RESEND_API_KEY. Test a real authorized recipient and expiry. Auth SMTP remains separate. No SMS provider required.
- Paystack. No credential changes. Test in sandbox only. Reconcile existing refunds before release and verify booking and subscription controls.
- Netlify. After acceptance deploy the reviewed build with SPA rewrites for /corporate and /company. Check Google and email callbacks and all roles on desktop and mobile widths.
- Mobile. Rebuild against the same staged project. Test two devices, a driver camera and manual code, loss of connectivity, a skipped date alongside a personal booking, and company membership changes.

No live delivery, hosted migration, actual two-device scan, full visual parity or concurrency stress test is certified. Confirm public duration, refund holds, return schedules, role grants and sender domain with operations before launch.
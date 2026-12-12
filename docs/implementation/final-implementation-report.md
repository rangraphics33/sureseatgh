# SureSeat 2.0 implementation status

Audit and local implementation status: 2026-12-12

## Completed locally

| Area | Local implementation | Runtime status |
|---|---|---|
| Booking list | Passenger-owned RPC now includes journey and subscription status; frontend no longer reads restricted columns directly. | Ready after migration; migration not applied to production. |
| Passenger payments | Payment history covers trip and subscription attempts; passenger-scoped refund request form and refund statuses are wired. | Ready after migration and function deployment. |
| Refund workflow | Refund requests, reserved balance checks, staff review, audit/notifications, Paystack processing and webhook synchronization. Provider mode must match the source payment. | Local code only. No live provider call executed. |
| Admin staff | Departments, staff assignments, permission catalog, suspension/reactivation and revoke controls use database-backed RPCs. | Ready after migration; invitation email still depends on Edge Function deployment and sender setup. |
| Admin audit/reporting | Audit log filters/export and permission-scoped aggregate reports; reports avoid raw payment and passenger detail rows. | Ready after migrations. |
| Profile updates | Passenger/driver email change through Supabase confirmation; driver name, phone and private profile photo controls. | Requires production auth redirect configuration and migration/storage state to match the register. |
| Error handling | Generic user-facing errors with redaction and correlation IDs; localhost write guard prevents production booking/payment mutations. | Application code only; secure centralized production logging is still not configured. |
| Local/production separation | Development environment checks and deployment/read-only inspection guide. | Local booking/payment mutations stay disabled until a separate development Supabase project is configured. |

## Proposed local migrations

Run only against an isolated development database after reviewing the complete schema and migration baseline. Do not push this directory to production as-is: the production migration ledger is missing earlier local versions even though principal effects exist in the live catalog.

| Version | File | Purpose |
|---|---|---|
| `20261212100000` | `20261212100000_admin_access_scoping.sql` | Scoped admin grants/permissions and access helpers. |
| `20261212110000` | `20261212110000_booking_list_status_contract.sql` | Booking list RPC return contract. |
| `20261212120000` | `20261212120000_passenger_payment_history.sql` | Passenger-owned payment history. |
| `20261212130000` | `20261212130000_staff_department_management.sql` | Department and staff management RPCs. |
| `20261212140000` | `20261212140000_admin_reports.sql` | Permission-scoped aggregate reporting. |
| `20261212150000` | `20261212150000_transport_refunds.sql` | Refund data, RPCs, notifications and payment-history refund status. |

## Validation and remaining work

- `npm test`: 141 tests passed.
- `npm run build`: passed; Vite reports the main JavaScript bundle exceeds 500 kB after minification.
- Full `npm run lint`: still reports four existing violations in `AdminSupportManagement.tsx`, `SubscriptionScreen.tsx`, and `auth/access.ts`; see the command output from this run. The newly added refund test is included in the test script.
- Local Supabase SQL execution/integration tests were unavailable because Docker is not installed. SQL migrations have source-level tests but have not been executed against PostgreSQL in this workspace.
- No production database writes, migration-history repair, Edge Function deployment, Paystack request, commit, push, or Netlify deployment occurred.
- Before release: complete a full hosted catalog diff (including exact function definitions, grants, RLS policies, triggers, indexes, and storage policies); reconcile migration history only after review; configure a separate dev Supabase project; deploy the local-only Edge Functions; configure/test the Resend sender; and configure Google OAuth consent-screen branding and allowed origins.

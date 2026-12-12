# SureSeat production migration reconciliation register

Audit date: 2026-12-12
Target: `uyvnuvukyvfnklpvbscf` (`sureseatghana's Project`, production)
Method: Supabase CLI migration listing plus read-only PostgreSQL catalog queries. No hosted writes were made.

## Ledger finding

The hosted ledger records versions `20261109150000` through `20261112150000` (16 migrations). The local directory contains 15 later versions, `20261112160000` through `20261212100000_admin_access_scoping.sql`, and none are in the hosted ledger. Catalog queries nevertheless find their principal tables, columns and RPCs in production. The ledger is therefore incomplete relative to the live schema. Do not run `supabase db push` or replay these files.

## Per-migration register

“Catalog present” means the migration's principal objects were found in the live catalog. It does not assert byte-for-byte equality of every function body or definition. A function-body/constraint/policy diff still needs review before repairing ledger history.

| Local version | Ledger | Live catalog evidence | Register status |
|---|---|---|---|
| `20261112160000_driver_route_preferences_and_fleet_search` | Missing | `driver_transport_route_preferences`; preference/search/assignment/directory RPCs | Principal effects present; detailed grants and policy diff pending |
| `20261112170000_admin_transport_payment_dashboard` | Missing | `admin_transport_payment_dashboard_summary()` | Principal effect present; body/grant diff pending |
| `20261112180000_driver_onboarding_routes_and_search_names` | Missing | route preference, pending preference, search and booking-list RPCs; later live driver schema | Principal effects present; exact function-body diff pending |
| `20261112190000_fix_driver_route_preference_lock` | Missing | `set_my_transport_route_preferences(uuid[])` exists | Principal function present; lock/body semantics need comparison |
| `20261112200000_driver_route_departure_publishing` | Missing | `driver_schedule_transport_departure(date,time)` and preference RPC exist | Principal effects present; policies/grants/body diff pending |
| `20261113100000_admin_driver_assignment_readiness` | Missing | eligible-driver, assignment-list and manifest RPCs | Principal effects present; body/grant diff pending |
| `20261116120000_driver_persistent_route_availability` | Missing | availability table; search, hold, booking-list, departure-list/start RPCs | Principal effects present; trigger/index/policy/grant diff pending |
| `20261211090000_secure_transport_boarding_tokens` | Missing | boarding token getter, verifier and confirmer RPCs | Principal effects present; trigger/policies/body/grants diff pending |
| `20261211100000_support_request_replies` | Missing | `support_request_messages`, reply RPC; live notification architecture | Principal effects present; trigger/policy/index diff pending |
| `20261211110000_profile_photo_replacement` | Missing | profile photo private bucket/policies were found in prior catalog inspection | Principal effects present; full storage policy diff pending |
| `20261211120000_recoverable_driver_onboarding` | Missing | `discard_my_pending_driver_application(uuid)` | Principal effect present; body/grant diff pending |
| `20261211130000_driver_review_lifecycle` | Missing | review-with-reason and review RPCs; live driver review notification data | Principal effects present; constraints/triggers/grants/body diff pending |
| `20261211140000_paystack_live_domain_support` | Missing | trip payment confirmer accepts provider domain; subscription confirmer also exists | Principal effect present; exact body diff pending |
| `20261211150000_transport_subscriptions` | Missing | subscription, subscription payment and usage tables; hold/confirm/list/dashboard RPCs | Principal effects present; constraints/indexes/policies/grants/body diff pending |
| `20261212100000_admin_access_scoping` | Missing | departments, access profiles, assignments, permission helpers and staff RPCs; corrected department join verified | Principal effects present; full constraint/policy/grant/body diff pending |

## Known functional mismatch

The existing `list_my_transport_bookings(integer,integer)` RPC is present and passenger-scoped. The app's follow-up direct table read requests `subscription_id`, for which `authenticated` lacks column SELECT. The RPC currently does not return `journey_status` or `subscription_id`. This is an application/RPC contract mismatch, not evidence that the original `20261116120000` migration failed. The local corrective migration `20261212110000_booking_list_status_contract.sql` fixes this without granting direct access.

## Migration-history repair decision

No repair command has been executed. CLI repair changes hosted migration history and requires separate approval. Before proposing individual `applied` repairs, compare each local migration with `pg_get_functiondef`, `pg_get_triggerdef`, constraints, indexes, policies, ACLs and storage policies. If any object differs, prepare corrective SQL first. Only after those checks and approval should history be repaired, one verified version at a time.

The command form, for a single verified version, is:

```powershell
npx supabase migration repair --status applied <verified-version> --remote=uyvnuvukyvfnklpvbscf
```

This is a reference only; it has not been run. Never pass all missing versions in one command without a completed exact diff.

## Docker note

Docker is not required for read-only production catalog queries. It is required by the current CLI's full `db dump` workflow and for local Supabase integration testing. On Windows, install Docker Desktop, enable WSL 2 integration, start Docker Desktop, then verify with `docker version`. Docker must be running before `supabase start` or a CLI dump that uses a local container. No Docker installation or hosted change was attempted.

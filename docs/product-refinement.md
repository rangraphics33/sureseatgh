# SureSeat Ghana release review

Local changes only. No hosted migration, provider configuration, live purchase, refund, deployment or role removal was performed. The supplied brief ends during section 25. The Make preview was unavailable. Visual fidelity and a physical scan remain unverified.

## Correction register

| Area | Finding and local outcome | Remaining proof |
|---|---|---|
| Welcome | Duplicate route search removed. Public route cards and links into authenticated booking retained. | Verify responsive layout and contact links |
| Identity | Signup trigger granted passenger to everyone. New trigger creates a profile only. An explicit authenticated enrollment sets passenger access or records a driver application start. | Verify email, Google and invite callbacks on staging, including session restore and local sign-out |
| Driver | An application can proceed without a passenger role. Existing admin review, document policies and driver operation checks retained. | Test submission, rejection, resubmission, pending dashboard, approval, suspension and cross-driver denial |
| Customer | Ghana-only contact entry, verified email and required profile for new booking and subscription rows. No SMS requirement. | Review incomplete legacy profiles before enabling the insert guards. Ensure profile completion does not interrupt in-progress trips |
| Checkout | Existing initializers sent email and a reference. Both now schedule a bounded customer reconciliation after checkout URL persistence. | Verify a sandbox transaction against actual Paystack customer records |
| Ticket | Web raster QR replaced with SVG. Mobile retained SVG. Both use server credentials with an owner-scoped status refresh, short display session and boxed digits. | Scan on two physical devices and validate cooldown |
| Settings, notifications, operations and admin | Shared theme, profile and navigation surfaces reviewed. Existing permission gates retained. | Staff-led walkthrough including payment history, refunds and departmental access |
| Corporate | Public information only. No corporate account, pricing or dispatch workflow specified in the supplied text. | Confirm service details before publishing |

## Account review

The read-only production count found three approved drivers, all with passenger roles. One had bookings or subscriptions. The signup trigger explains a mechanism for accidental grants. No row proves an individual's intent. Run docs/review-dual-accounts.sql after the migration as an authorized administrator. Keep results private. Review applications, account ownership, transaction history, upcoming journeys, entitlements and support requests. Record each decision and user consent in the restricted audit workflow. Retain unresolved accounts and all historical records. No automatic revocation. Any future revocation requires a separate reviewed change with a restore record and active-session retest.

## Staging order

1. Use an isolated database at the existing payment-environment migration level. Back up schema, grants, trigger definitions and role assignments. Freeze new registrations while coordinating clients and schema. Legacy clients cannot complete the new enrollment flow.
2. Apply 20261215090000_customer_enrollment.sql followed by 20261215091000_ticket_state.sql. Run the diagnostic. Check RLS as a passenger, unaffiliated applicant, approved driver, dual user, restricted user and unauthorized staff. The local PGlite fixture exercises a reduced schema only.
3. Deploy initialize-transport-payment, initialize-transport-subscription-payment and verify-transport-payment from this checkout, including the shared helper. Keep existing JWT, domain, callback, webhook and credential settings. No new client secrets. Rebuild the website and mobile bundle together. Test the hosted checkout in test mode only.
4. Check both callbacks, a declined attempt, cancellation, repeated callbacks and duplicate webhooks. Compare confirmed booking, capacity, payment history, admin report and receipt. Test subscription purchase and renewal. Confirm prior test payments cannot activate live entitlements. Never use a live charge for automation.
5. Open a test ticket before boarding, scan when boarding opens with the assigned driver, check leading zeros, incorrect code limits and cooldown, wrong departure, replay and conflicting scans. Check backgrounding, offline expiry, boarding, start, completion request and closure on both platforms. Test light and dark mode and screen readers.
6. Before production rollout, clear all staging findings and obtain approval. If interrupted, pause signup and new purchases, preserve verification and webhooks, reconcile pending attempts, restore previous client/function versions with compatible schema and review enrollment records. Never restore unconditional role grants or roll back financial history.

## Email and phone

A Resend Edge secret does not prove Auth SMTP delivery. In Resend Domains verify the sending domain and DNS. In Supabase Authentication, SMTP Settings enable custom SMTP with a verified From address, sender SureSeat Ghana, smtp.resend.com, port 465, user resend and the sending API key in the password field. In Authentication, Providers, Email enable Confirm email, select six digits and a short expiry such as 600 seconds. In Email Templates, Confirm signup include {{ .Token }} and retain {{ .ConfirmationURL }} for link users. Keep password recovery separate. Review URL Configuration for actual web and mobile callbacks. In Rate Limits configure verification throttles and at least 60 seconds between sends. Enable abuse protection before public launch. Test two real inboxes, wrong codes, reuse, expiry and resend. A client countdown is not an abuse control. See [Supabase templates](https://supabase.com/docs/guides/auth/auth-email-templates), [rate limits](https://supabase.com/docs/guides/auth/rate-limits) and [Resend SMTP](https://resend.com/docs/send-with-supabase-smtp).

No SMS delivery was established. Native [Supabase phone providers](https://supabase.com/docs/guides/auth/phone-login) include Twilio, MessageBird and Vonage. Twilio offers a published [Ghana tariff](https://www.twilio.com/en-us/sms/pricing/gh) of USD 0.3741 per outbound segment at review, subject to price changes and fees. Obtain Ghana quotes and sender approvals from the alternatives. Compare latency and delivery on local networks before choosing. Native integration avoids operating a custom SMS hook. After budget approval configure a staging provider, sender, Ghana geographic limits, spend caps and resend throttles. Use signed-in phone change and verification, bind pending state to the requested number and clear it on change. Only an exact confirmed Auth number establishes verified status. No paid provider or phone OTP flow enabled.

## Customer reconciliation

[Paystack Customer API](https://paystack.com/docs/api/customer/) supports lookup by email, creation and updates by code. The server re-resolves the current email on each fresh checkout, checks the provider domain and updates only names and phone. No persistent customer-code mapping, customer migration across emails, identity documents, payment retries or arbitrary metadata. A missing customer can be created on a definite 404. Outages and uncertain responses defer to the next fresh checkout. Dashboard column visibility is unverified. Compare a test customer before and after a profile edit.

## Source inventory

React interface files and named components. Shared components can appear in multiple workspaces. This is a static inventory, not runtime coverage.

- Web App.tsx · SubscriptionScreen, PassengerPaymentHistory, DriverApplicationReview, IdentityVerificationReview, AdminDashboard, FleetManagement, DriverAssignedVehicle, ScheduledDepartureManagement, AdminPeopleDirectory, StaffAccessManagement, AdminSupportManagement, AuditLogManagement, AdminReports, AdminRefundManagement, DriverTransportWorkspace, PendingDriverOverview, DriverRoutePreferences, PageTitle, PreviewLabel, EmptyState, StatCard, NetworkStatusNotice, App, renderBookingForm, renderPassenger, renderDriver, renderAdmin, PassengerBoardingPass, PassCredential, PassengerHome, ProfileScreen, DriverProfile, ProfileEmailUpdate, DriverProfileEditor, DriverProfilePhoto, SupportForm, SupportRequestThread
- Web components/LandingPage.tsx · LandingPage
- Web components/Skeleton.tsx · Skeleton, DashboardSkeleton, SectionSkeleton
- Web features/admin/AdminDashboard.tsx · MetricCard, AdminDashboard
- Web features/admin/AdminPeopleDirectory.tsx · AdminPeopleDirectory
- Web features/admin/AdminPersonSupportDetails.tsx · AdminPersonSupportDetails
- Web features/admin/AdminRefundManagement.tsx · AdminRefundManagement, PaymentLedger
- Web features/admin/AdminReports.tsx · AdminReports
- Web features/admin/AdminSupportManagement.tsx · AdminSupportManagement
- Web features/admin/AuditLogManagement.tsx · AuditLogManagement
- Web features/admin/DriverApplicationReview.tsx · DriverApplicationReview
- Web features/admin/FleetManagement.tsx · PageTitle, FleetManagement, MaintenanceItem, DriverAssignedVehicle
- Web features/admin/IdentityVerificationReview.tsx · IdentityVerificationReview
- Web features/admin/ScheduledDepartureManagement.tsx · ScheduledDepartureManagement
- Web features/admin/StaffAccessManagement.tsx · StaffAccessManagement
- Web features/auth/AuthProvider.tsx · AuthProvider
- Web features/auth/AuthRouter.tsx · DriverRoutePreferences, AccessMessage, WorkspacePicker, VerificationNotice, DriverApplication, AuthFailure, AcceptStaffInvitation, AuthRouter
- Web features/auth/AuthScreen.tsx · AuthScreen, GoogleMark
- Web features/auth/Enrollment.tsx · Enrollment, VerifyEmail
- Web features/driver/DriverApplicationStatus.tsx · DriverApplicationStatus
- Web features/driver/DriverAvailability.tsx · DriverAvailability
- Web features/driver/DriverRoutePreferences.tsx · DriverRoutePreferences
- Web features/driver/DriverRouteSelector.tsx · DriverRouteSelector
- Web features/driver/DriverTransportWorkspace.tsx · DriverTransportWorkspace, DriverBoardingScanner, Detector
- Web features/driver/PendingDriverOverview.tsx · PendingDriverOverview
- Web features/passenger/PassengerPaymentHistory.tsx · CheckPayment, PassengerPaymentHistory
- Web features/subscriptions/SubscriptionScreen.tsx · SubscriptionScreen
- Web main.tsx · Module entry
- Mobile alerts.tsx · Preferences, PreferencesButton, Inbox
- Mobile app/_layout.tsx · ErrorBoundary, Routes, Layout, Shell
- Mobile app/account.tsx · Reset, Account
- Mobile app/auth.tsx · Auth
- Mobile app/callback.tsx · Callback
- Mobile app/index.tsx · Welcome
- Mobile app/payment-return.tsx · PaymentReturn
- Mobile booking.tsx · RidePicker, Frame, Summary, BookingPanel, History, Trips, TripReceipt
- Mobile cards.tsx · VehicleCard, QRDisplay, BoardingTicket, TripCard, PlanCard, NotificationItem
- Mobile dashboard.tsx · BottomNav, Icon, TabBody, RouteArt, Section, Profile, Driver, Dashboard
- Mobile draft.tsx · Draft
- Mobile finder.tsx · Selector, DepartureSelector, Finder
- Mobile gate.tsx · Gate, Panel
- Mobile help.tsx · NewRequest, RequestChange, Thread, Desk, Help
- Mobile live.tsx · Broadcast, Tracking
- Mobile onboarding.tsx · Onboarding, Form
- Mobile packages.tsx · PlanCheck, Previous, Purchase, Browse, PlanTools, Coverage
- Mobile refunds.tsx · RefundReview
- Mobile service.tsx · Service
- Mobile session.tsx · SessionContext, SessionProvider, MemberContext, SignOut, ProfileForm, MemberProvider
- Mobile settings.tsx · AccountPhoto, Security, AccountTools
- Mobile tools.tsx · Panel, LinkButton
- Mobile ui.tsx · AppearanceProvider, ThemeButton, AppearanceCard, Icon, Action, IconButton, Avatar, Header, Page, Field, Password, FourDigitCode, DocumentUpload, Card, Status, Feedback, Skeleton, Sheet, SearchField, Choice
- Mobile work.tsx · Work, Earnings, WorkTools, RunSummary

## Workspace destinations

- Home
- Booking
- My Trips
- Payment history
- My Subscription
- Overview
- Assigned Trips
- Boarding Gate
- Active Trip
- Earnings
- Bookings
- Trips
- Drivers
- Live Tracking
- Profile & Verification
- Notifications
- Help & Support
- Passenger Manifest
- Driver Profile
- Passengers
- Vehicles
- Routes
- Pickup points
- Driver applications
- Payments
- Refund requests
- Identity verification
- Support requests
- Reports & analytics
- Audit logs
- Platform settings
- Staff & access
- Plans
- Account

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const migration = await readFile(new URL('../supabase/migrations/20261211150000_transport_subscriptions.sql', import.meta.url), 'utf8')
const initializer = await readFile(new URL('../supabase/functions/initialize-transport-subscription-payment/index.ts', import.meta.url), 'utf8')
const verifier = await readFile(new URL('../supabase/functions/verify-transport-subscription-payment/index.ts', import.meta.url), 'utf8')
const webhook = await readFile(new URL('../supabase/functions/paystack-transport-webhook/index.ts', import.meta.url), 'utf8')
const service = await readFile(new URL('../src/services/transportSubscriptions.ts', import.meta.url), 'utf8')
const bookingService = await readFile(new URL('../src/services/transportBookings.ts', import.meta.url), 'utf8')
const app = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8')
const subscriptionUi = await readFile(new URL('../src/features/subscriptions/SubscriptionScreen.tsx', import.meta.url), 'utf8')

test('subscription price, schedule, route and journey allowance are calculated and checked server-side', () => {
  assert.match(migration, /create_transport_subscription_hold/)
  assert.match(migration, /full_route_fare/)
  assert.match(migration, /service_dates date\[\]/)
  assert.match(migration, /journeys_allowed integer/)
  assert.match(migration, /Identity verification is required before buying a subscription/)
})

test('subscription Paystack attempts are distinct and only trusted service role can apply payment', () => {
  assert.match(migration, /transport_subscription_payment_attempts/)
  assert.match(migration, /provider_reference text not null unique/)
  assert.match(migration, /auth\.role\(\)<>'service_role'/)
  assert.match(migration, /p_amount_minor<>v_attempt\.amount_minor/)
  assert.match(migration, /coalesce\(p_provider_domain,''\) not in \('test','live'\)/)
  assert.match(initializer, /reserve_transport_subscription_payment/)
  assert.match(initializer, /verifyPaystackReference/)
  assert.match(initializer, /callback\.searchParams\.set\('subscription_payment', 'return'\)/)
  assert.match(verifier, /applyVerifiedSubscriptionTransaction/)
  assert.match(webhook, /applyVerifiedSubscriptionTransaction/)
  assert.match(service, /create_transport_subscription_hold/)
  assert.match(subscriptionUi, /transportSubscriptionService\.initialize/)
})

test('subscription booking reserves capacity and consumes one package journey atomically', () => {
  assert.match(migration, /create_subscription_transport_booking/)
  assert.match(migration, /create_transport_booking_hold/)
  assert.match(migration, /transport_subscription_one_journey_per_direction_idx/)
  assert.match(migration, /journeys_used=journeys_used\+1/)
  assert.match(migration, /subscription_id uuid references public\.transport_subscriptions/)
  assert.match(migration, /transport_subscription_usages/)
  assert.match(migration, /Payment or subscription entitlement is not verified/)
  assert.match(bookingService, /create_subscription_transport_booking/)
  assert.match(app, /createSubscriptionBooking/)
  assert.match(app, /Use my active subscription for this eligible journey/)
})

test('subscription checkout errors show passenger-safe copy instead of local project configuration', () => {
  assert.match(subscriptionUi, /subscriptionErrorMessage\(error/)
  assert.match(subscriptionUi, /Your existing trips and payments are unaffected/)
  assert.match(subscriptionUi, /Your subscription updates after payment is verified/)
  assert.doesNotMatch(subscriptionUi, /disabled while this app uses the production Supabase project/)
  assert.doesNotMatch(subscriptionUi, /Subscription state, purchase, payment, and route changes are not connected in live mode/)
})

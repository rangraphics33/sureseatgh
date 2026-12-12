import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const migration = readFileSync(new URL('../supabase/migrations/20261112180000_driver_onboarding_routes_and_search_names.sql', import.meta.url), 'utf8')
const lockFixMigration = readFileSync(new URL('../supabase/migrations/20261112190000_fix_driver_route_preference_lock.sql', import.meta.url), 'utf8')
const selector = readFileSync(new URL('../src/features/driver/DriverRouteSelector.tsx', import.meta.url), 'utf8')
const review = readFileSync(new URL('../src/features/admin/DriverApplicationReview.tsx', import.meta.url), 'utf8')
const bookingService = readFileSync(new URL('../src/services/transportBookings.ts', import.meta.url), 'utf8')
const authService = readFileSync(new URL('../src/services/auth.ts', import.meta.url), 'utf8')
const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')

test('driver application route preferences can be saved while the application is pending', () => {
  assert.match(migration, /add column if not exists seating_capacity integer/i)
  assert.match(migration, /latest_application_status text[\s\S]*?in \('pending', 'approved'\)/i)
  assert.match(migration, /status = 'published'/i)
  assert.match(selector, /rows\.filter\(\(route\) => route\.published\)/)
  assert.match(selector, /No published routes are available yet/)
})

test('route preference writes use PostgreSQL’s supported two-integer advisory lock overload', () => {
  const lockCall = /pg_advisory_xact_lock\(hashtext\('sureseat-driver-route-preferences'\), hashtext\(auth\.uid\(\)::text\)\)/
  assert.match(migration, lockCall)
  assert.match(lockFixMigration, lockCall)
  assert.doesNotMatch(lockFixMigration, /hashtext\('sureseat-driver-route-preferences'\)::bigint, hashtext/)
})

test('administrator review shows applicant vehicle capacity and preferred routes', () => {
  assert.match(review, /application\.seatingCapacity/)
  assert.match(review, /application\.preferredRoutes\.map/)
  assert.match(migration, /list_pending_driver_route_preferences[\s\S]*?current_user_has_permission\('drivers\.approve'\)/)
  assert.match(authService, /rpc\('list_pending_driver_route_preferences'\)/)
})

test('passenger availability returns the assigned driver name for a matching scheduled departure', () => {
  assert.match(migration, /search_available_transport_departures[\s\S]*?coalesce\(driver_profile\.full_name, 'Assigned driver'\)/)
  assert.match(migration, /d\.route_id = p_route_id[\s\S]*?d\.travel_date = p_travel_date[\s\S]*?capacity\.available_seats > 0/)
  assert.match(bookingService, /driver: row\.driver/)
  assert.match(migration, /list_my_transport_bookings[\s\S]*?coalesce\(driver_profile\.full_name, 'Assigned driver'\)/)
  assert.match(app, /bookingWithDriver = authMode === 'supabase' \? \{ \.\.\.booking, driver: pendingRide\.driver, coveredBySubscription: useSubscriptionEntitlement \}/)
})

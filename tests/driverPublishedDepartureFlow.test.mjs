import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const root = new URL('../', import.meta.url)
const migration = readFileSync(new URL('supabase/migrations/20261116120000_driver_persistent_route_availability.sql', root), 'utf8')
const selector = readFileSync(new URL('src/features/driver/DriverRouteSelector.tsx', root), 'utf8')
const preferences = readFileSync(new URL('src/features/driver/DriverRoutePreferences.tsx', root), 'utf8')
const availability = readFileSync(new URL('src/features/driver/DriverAvailability.tsx', root), 'utf8')
const driverWorkspace = readFileSync(new URL('src/features/driver/DriverTransportWorkspace.tsx', root), 'utf8')
const availabilityService = readFileSync(new URL('src/services/driverRoutePreferences.ts', root), 'utf8')
const bookingMigration = readFileSync(new URL('supabase/migrations/20261116120000_driver_persistent_route_availability.sql', root), 'utf8')
const bookingService = readFileSync(new URL('src/services/transportBookings.ts', root), 'utf8')
const passengerApp = readFileSync(new URL('src/App.tsx', root), 'utf8')

test('driver chooses exactly one route in the signup and profile selector', () => {
  assert.match(selector, /type="radio"/)
  assert.doesNotMatch(selector, /type="checkbox"/)
  assert.match(selector, /onChange\(\[route\.id\]\)/)
  assert.match(migration, /cardinality\(v_route_ids\) <> 1/)
  assert.match(preferences, /preferences\.length === 1/)
  assert.match(preferences, /Choose one route below and save it/)
})

test('approved owner-driver can go online without a fleet vehicle assignment', () => {
  assert.match(migration, /alter column vehicle_id drop not null/)
  assert.match(migration, /driver_application_id uuid[\s\S]*?references public\.driver_applications/)
  assert.match(migration, /create function public\.set_my_transport_availability\(p_departure_windows text\[\]\)/)
  assert.match(migration, /v_application_status is distinct from 'approved'/)
  assert.match(migration, /da\.seating_capacity between 1 and 200/)
  assert.match(migration, /count\(distinct doc\.document_type\)[\s\S]*?\) = 5/)
  assert.doesNotMatch(migration.match(/create function public\.set_my_transport_availability[\s\S]*?\n\$\$;/)?.[0] ?? '', /public\.vehicle_assignments/)
  assert.match(migration, /grant execute on function public\.set_my_transport_availability\(text\[\]\) to authenticated/)
  assert.match(migration, /from public, anon/)
})

test('driver sets recurring Morning or Evening availability and can go offline', () => {
  assert.match(availability, /type="checkbox"/)
  assert.match(availability, /Passengers choose their own travel date/)
  assert.match(availability, /'Go offline'/)
  assert.match(availabilityService, /rpc\('list_my_transport_availability'\)/)
  assert.match(availabilityService, /rpc\('set_my_transport_availability'/)
  assert.match(driverWorkspace, /<DriverAvailability \/>/)
})

test('passenger search materializes a dated shared trip and books into that trip', () => {
  const createHold = bookingMigration.match(/create or replace function public\.create_transport_booking_hold\([\s\S]*?\n\$\$;/)?.[0] ?? ''
  assert.match(bookingMigration, /insert into public\.transport_departures \([\s\S]*?driver_application_id, status, capacity, created_by/)
  assert.match(bookingMigration, /a\.departure_window = p_departure_window/)
  assert.match(bookingMigration, /and \(d\.driver_application_id is null or exists \([\s\S]*?driver_transport_availability/)
  assert.doesNotMatch(bookingMigration, /p_departure_window = 'Evening' and localtime >= time '12:00'/)
  assert.doesNotMatch(createHold, /v_departure\.departure_time >= time '12:00' and v_now::time < time '12:00'/)
  assert.match(bookingMigration, /create or replace function public\.create_transport_booking_hold/)
  assert.match(bookingService, /rpc\('search_available_transport_departures'/)
  assert.match(bookingService, /rpc\('create_transport_booking_hold'/)
  assert.match(bookingService, /return hour < 12 \? 'Morning' : 'Evening'/)
  assert.match(passengerApp, /No driver is online for/)
})

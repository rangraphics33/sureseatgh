import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const migration = readFileSync(new URL('../supabase/migrations/20261113100000_admin_driver_assignment_readiness.sql', import.meta.url), 'utf8')
const fleet = readFileSync(new URL('../src/features/admin/FleetManagement.tsx', import.meta.url), 'utf8')
const departures = readFileSync(new URL('../src/features/admin/ScheduledDepartureManagement.tsx', import.meta.url), 'utf8')
const departureService = readFileSync(new URL('../src/services/transportDepartures.ts', import.meta.url), 'utf8')
const routeSelector = readFileSync(new URL('../src/features/driver/DriverRouteSelector.tsx', import.meta.url), 'utf8')

test('existing approved active drivers receive a missing driver role from their reviewed application', () => {
  assert.match(migration, /distinct on \(da\.user_id\)[\s\S]*?order by da\.user_id, da\.created_at desc, da\.id desc/)
  assert.match(migration, /latest\.status = 'approved' and latest\.reviewed_by is not null/)
  assert.match(migration, /on conflict \(user_id, role\) do nothing/)
  assert.match(migration, /list_eligible_vehicle_drivers[\s\S]*?latest_application\.status = 'approved'/)
})

test('Fleet scheduling and owner-driver availability remain separate', () => {
  assert.match(fleet, /No active approved drivers are available to assign/)
  assert.match(fleet, /Driver application documents do not replace vehicle fleet documents/)
  assert.match(departures, /Approved drivers with their own reviewed vehicle can go online/)
  assert.match(departures, /Open fleet management/)
})

test('Admin can view confirmed passenger journeys already linked to a shared departure', () => {
  assert.match(migration, /create function public\.admin_list_transport_departure_manifest\(p_departure_id uuid\)/)
  assert.match(migration, /current_user_has_permission\('bookings\.read'\)/)
  assert.match(migration, /b\.status in \('confirmed', 'completed'\)/)
  assert.match(migration, /revoke all on function public\.admin_list_transport_departure_manifest\(uuid\) from public, anon/)
  assert.match(departureService, /rpc\('admin_list_transport_departure_manifest'/)
  assert.match(departures, /Bookings are automatically attached to the selected driver and vehicle/)
  assert.match(departures, /View passengers/)
})

test('driver route choices have a filter and show one selected route with stop context', () => {
  assert.match(routeSelector, /type="search"/)
  assert.match(routeSelector, /type="radio"/)
  assert.match(routeSelector, /onChange\(\[route\.id\]\)/)
  assert.match(routeSelector, /Selected route/)
  assert.match(routeSelector, /route\.stops\.length/)
})

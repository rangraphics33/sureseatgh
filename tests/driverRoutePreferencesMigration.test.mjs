import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const migration = readFileSync(new URL('../supabase/migrations/20261112160000_driver_route_preferences_and_fleet_search.sql', import.meta.url), 'utf8')
const driverUi = readFileSync(new URL('../src/features/driver/DriverRoutePreferences.tsx', import.meta.url), 'utf8')
const schedulingUi = readFileSync(new URL('../src/features/admin/ScheduledDepartureManagement.tsx', import.meta.url), 'utf8')
const fleetUi = readFileSync(new URL('../src/features/admin/FleetManagement.tsx', import.meta.url), 'utf8')
const peopleUi = readFileSync(new URL('../src/features/admin/AdminPersonSupportDetails.tsx', import.meta.url), 'utf8')

test('drivers manage only their own preferences for published routes', () => {
  assert.match(migration, /create table public\.driver_transport_route_preferences/i)
  assert.match(migration, /alter table public\.driver_transport_route_preferences enable row level security/i)
  assert.match(migration, /create function public\.set_my_transport_route_preferences\(p_route_ids uuid\[\]\)[\s\S]*?current_user_has_role\('driver'\)[\s\S]*?da\.status = 'approved'[\s\S]*?r\.status = 'published'[\s\S]*?write_audit_log/i)
  assert.match(migration, /create function public\.list_my_transport_route_preferences\(\)[\s\S]*?pref\.driver_user_id = auth\.uid\(\)/i)
  assert.match(migration, /grant execute on function public\.set_my_transport_route_preferences\(uuid\[\]\) to authenticated/i)
  assert.match(driverUi, /Save working route/)
})

test('admin scheduling surfaces driver preferences while retaining an explicit override', () => {
  assert.match(migration, /create function public\.list_transport_departure_assignments\(\)[\s\S]*?preferred_route_ids uuid\[\][\s\S]*?current_user_has_permission\('routes\.manage'\)/i)
  assert.match(schedulingUi, /Preferred route/)
  assert.match(schedulingUi, /Show drivers who prefer a different route/)
})

test('fleet search can match the active assigned driver by name', () => {
  assert.match(migration, /create function public\.list_vehicle_assignment_directory\(\)[\s\S]*?current_user_has_permission\('vehicles\.manage'\)[\s\S]*?where va\.ended_at is null/i)
  assert.match(fleetUi, /vehicle\.active_driver_name/)
  assert.match(fleetUi, /driver name/i)
})

test('admin driver details include preferred routes and existing contact edit controls', () => {
  assert.match(migration, /create function public\.list_driver_transport_route_preferences\(p_driver_user_id uuid\)[\s\S]*?drivers\.read[\s\S]*?drivers\.approve/i)
  assert.match(peopleUi, /Preferred routes/)
  assert.match(peopleUi, /Edit contact details/)
  assert.match(peopleUi, /Save changes/)
  assert.match(peopleUi, /Promise\.allSettled/)
  assert.match(peopleUi, /documentError/)
})

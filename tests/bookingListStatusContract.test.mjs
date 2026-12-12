import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const service = readFileSync(new URL('../src/services/transportBookings.ts', import.meta.url), 'utf8')
const migration = readFileSync(new URL('../supabase/migrations/20261212110000_booking_list_status_contract.sql', import.meta.url), 'utf8')

test('booking history loads journey and subscription state from the owner-scoped RPC', () => {
  assert.match(service, /rpc\('list_my_transport_bookings'/)
  assert.doesNotMatch(service, /from\('transport_bookings'\)[\s\S]{0,140}select\('id,journey_status,subscription_id'\)/)
  assert.match(service, /items: rows\.map\(\(row\) => toBookingRecord\(row\)\)/)
  assert.match(migration, /journey_status text,[\s\S]*subscription_id uuid/)
  assert.match(migration, /b\.passenger_user_id = auth\.uid\(\)/)
  assert.match(migration, /grant execute on function public\.list_my_transport_bookings\(integer, integer\) to authenticated/)
  assert.match(migration, /revoke all on function public\.list_my_transport_bookings\(integer, integer\) from public, anon/)
})

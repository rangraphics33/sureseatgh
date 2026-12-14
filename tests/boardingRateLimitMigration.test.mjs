import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const migration = readFileSync(new URL('../supabase/migrations/20261212170000_secure_transport_boarding_rate_limits.sql', import.meta.url), 'utf8')
const service = readFileSync(new URL('../src/services/transportDriver.ts', import.meta.url), 'utf8')
const bookingService = readFileSync(new URL('../src/services/transportBookings.ts', import.meta.url), 'utf8')
const gate = readFileSync(new URL('../src/features/driver/DriverTransportWorkspace.tsx', import.meta.url), 'utf8')

test('attempt state and configuration are private and inaccessible to user roles', () => {
  assert.match(migration, /create table if not exists private\.transport_boarding_verification_attempts/i)
  assert.match(migration, /primary key \(driver_user_id, departure_id\)/i)
  assert.match(migration, /enable row level security/i)
  assert.match(migration, /revoke all on private\.transport_boarding_verification_attempts from public, anon, authenticated/i)
  assert.match(migration, /values \(true, 5, 300, 300\)/i)
  assert.doesNotMatch(migration, /attempted_code|submitted_token/i)
})

test('driver-wide attempt gate serializes requests and persists failure responses without raising', () => {
  const gateBody = migration.match(/create or replace function private\.transport_boarding_attempt_gate[\s\S]*?as \$\$([\s\S]*?)\n\$\$;/i)?.[1] ?? ''
  assert.ok(gateBody, 'attempt gate definition is present')
  assert.match(migration, /pg_advisory_xact_lock\(pg_catalog\.hashtextextended\(p_driver_user_id::text, 0\)\)/i)
  assert.match(migration, /last_failed_at > v_now - make_interval\(secs => v_window\)/i)
  assert.match(migration, /if v_total >= v_limit then[\s\S]*?cooldown_until = v_now \+ make_interval\(secs => v_cooldown\)/i)
  assert.match(migration, /return query select 'INVALID_CODE'/i)
  assert.match(migration, /return query select 'RATE_LIMITED'/i)
  assert.doesNotMatch(gateBody, /raise exception/i)
})

test('both verification and confirmation call the same gate and recheck booking/payment eligibility', () => {
  assert.match(migration, /private\.transport_boarding_attempt_gate\(auth\.uid\(\), p_departure_id, false, not v_is_qr\)/i)
  assert.match(migration, /public\.transport_subscription_usages/i)
  assert.match(migration, /journey_status <> 'not_boarded'/i)
  assert.match(migration, /transport_payment_attempts/i)
  assert.match(migration, /get_transport_boarding_verification_status/i)
})

test('QR uses a separate high-entropy credential while manual entry remains four digits', () => {
  assert.match(migration, /boarding_qr_token text/i)
  assert.match(migration, /extensions\.gen_random_bytes\(24\)/i)
  assert.match(migration, /get_my_transport_boarding_qr_token/i)
  assert.match(migration, /boarding_qr_token = substring\(p_token from 4\)/i)
  assert.match(migration, /p_enforce_cooldown boolean default true/i)
})

test('legacy direct booking-code boarding RPC cannot bypass the secure token flow', () => {
  assert.match(migration, /revoke all on function public\.verify_transport_booking_code\(text\) from public, anon, authenticated/i)
})

test('driver UI shows a server-backed cooldown and safe invalid-code feedback', () => {
  assert.match(service, /get_transport_boarding_verification_status/)
  assert.match(bookingService, /get_my_transport_boarding_qr_token/)
  assert.match(gate, /Incorrect boarding code\. Please check the code and try again\./)
  assert.match(gate, /Too many unsuccessful attempts\. For security reasons, please wait before trying again\./)
  assert.match(gate, /Try again in/)
})

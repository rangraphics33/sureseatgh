import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const migration = readFileSync(new URL('../supabase/migrations/20261212170000_secure_transport_boarding_rate_limits.sql', import.meta.url), 'utf8')
const boardingRpc = readFileSync(new URL('../supabase/migrations/20261211090000_secure_transport_boarding_tokens.sql', import.meta.url), 'utf8')
const workspace = readFileSync(new URL('../src/features/driver/DriverTransportWorkspace.tsx', import.meta.url), 'utf8')
const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')

test('boarding codes are cryptographically generated as four digits and unique per departure', () => {
  assert.match(migration, /extensions\.gen_random_bytes\(4\)/i)
  assert.match(migration, /lpad\(\(v_number % 10000\)::text, 4, '0'\)/i)
  assert.match(migration, /create unique index if not exists transport_bookings_departure_boarding_code_uidx[\s\S]*?\(departure_id, boarding_token\)/i)
  assert.match(migration, /drop index if exists public\.transport_bookings_boarding_token_uidx/i)
  assert.match(migration, /generate_transport_boarding_code\(new\.departure_id/i)
})

test('existing active passes are reissued and boarding verification remains departure-scoped', () => {
  assert.match(migration, /where b\.status in \('confirmed', 'completed'\)[\s\S]*?set boarding_token = public\.generate_transport_boarding_code/i)
  assert.match(boardingRpc, /where b\.departure_id = p_departure_id[\s\S]*?b\.boarding_token = nullif\(btrim\(p_token\)/i)
  assert.match(boardingRpc, /d\.id = p_departure_id and d\.driver_user_id = auth\.uid\(\)/i)
})

test('driver manual entry is numeric and capped at four digits while the passenger QR uses its private credential', () => {
  assert.match(workspace, /inputMode="numeric" pattern="\[0-9\]\{4\}" maxLength=\{4\}/)
  assert.match(workspace, /setBoardingCode\(event\.target\.value\.replace\(\/\[\^0-9\]\/g, ''\)\.slice\(0, 4\)\)/)
  assert.match(workspace, /four-digit boarding code/i)
  assert.match(app, /boarding-code" aria-label="Four-digit boarding code"/)
})

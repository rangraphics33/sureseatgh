import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const migration = readFileSync(new URL('../supabase/migrations/20261212150000_transport_refunds.sql', import.meta.url), 'utf8')
const processor = readFileSync(new URL('../supabase/functions/process-transport-refund/index.ts', import.meta.url), 'utf8')

test('refund workflow references existing verified payment attempts and keeps records private', () => {
  assert.match(migration, /references public\.transport_payment_attempts\(id\)/)
  assert.match(migration, /references public\.transport_subscription_payment_attempts\(id\)/)
  assert.match(migration, /alter table public\.transport_refunds enable row level security/i)
  assert.match(migration, /revoke all on public\.transport_refunds from public, anon, authenticated/i)
  assert.match(migration, /current_user_has_permission\('refunds\.manage'\)/)
  assert.match(migration, /unique \(passenger_user_id, idempotency_key\)/)
})

test('refund processor verifies admin permission and binds Paystack mode to payment domain', () => {
  assert.match(processor, /current_user_has_permission/)
  assert.match(processor, /provider_domain !== expectedDomain/)
  assert.match(processor, /reference: refund\.provider_refund_reference/)
  assert.match(processor, /record_transport_refund_result/)
})

test('payment history returns latest associated refund status', () => {
  assert.match(migration, /create or replace function public\.list_my_transport_payment_history/i)
  assert.match(migration, /select r\.status from public\.transport_refunds r where r\.payment_attempt_id = p\.id/)
  assert.match(migration, /select r\.status from public\.transport_refunds r where r\.subscription_payment_attempt_id = p\.id/)
})

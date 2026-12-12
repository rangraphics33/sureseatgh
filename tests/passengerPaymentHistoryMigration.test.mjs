import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const sql = readFileSync(new URL('../supabase/migrations/20261212120000_passenger_payment_history.sql', import.meta.url), 'utf8')
const ui = readFileSync(new URL('../src/features/passenger/PassengerPaymentHistory.tsx', import.meta.url), 'utf8')

test('payment history reuses existing trip and subscription attempts with passenger ownership checks', () => {
  assert.match(sql, /from public\.transport_payment_attempts p/)
  assert.match(sql, /from public\.transport_subscription_payment_attempts p/)
  assert.match(sql, /p\.passenger_user_id = auth\.uid\(\)/)
  assert.match(sql, /s\.passenger_user_id = auth\.uid\(\)/)
  assert.match(sql, /grant execute on function public\.list_my_transport_payment_history\(integer\) to authenticated/)
  assert.match(sql, /revoke all on function public\.list_my_transport_payment_history\(integer\) from public, anon/)
  assert.match(ui, /transportPaymentHistoryService\.listMine\(\)/)
  assert.match(ui, /No payments yet/)
})

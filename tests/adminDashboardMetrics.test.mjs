import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const dashboard = readFileSync(new URL('../src/services/adminDashboard.ts', import.meta.url), 'utf8')
const view = readFileSync(new URL('../src/features/admin/AdminDashboard.tsx', import.meta.url), 'utf8')
const migration = readFileSync(new URL('../supabase/migrations/20261112170000_admin_transport_payment_dashboard.sql', import.meta.url), 'utf8')
const subscriptionScreen = readFileSync(new URL('../src/features/subscriptions/SubscriptionScreen.tsx', import.meta.url), 'utf8')

test('admin dashboard reads booking and active-trip counts from existing transport tables', () => {
  assert.match(dashboard, /countRows\('Bookings', 'transport_bookings', access, 'bookings\.read'\)/)
  assert.match(dashboard, /countRows\('Active trips', 'transport_departures', access, 'bookings\.read', \['boarding', 'in_progress'\]\)/)
  assert.match(view, /'Transport payments', 'Subscriptions'/)
})

test('payment dashboard exposes only authorized aggregate counts', () => {
  assert.match(dashboard, /rpc\('admin_transport_payment_dashboard_summary'\)/)
  assert.doesNotMatch(dashboard, /from\('transport_payment_attempts'\)/)
  assert.match(migration, /security definer[\s\S]*?set search_path = ''[\s\S]*?current_user_has_permission\('subscriptions\.read'\)/i)
  assert.match(migration, /count\(\*\) filter \(where a\.status = 'succeeded'\)/i)
  assert.match(migration, /grant execute on function public\.admin_transport_payment_dashboard_summary\(\) to authenticated/i)
  assert.doesNotMatch(migration, /provider_reference|authorization_url|passenger_user_id/i)
})

test('subscriptions stay clearly disconnected until a subscription backend exists', () => {
  assert.match(dashboard, /label: 'Subscriptions'[\s\S]*?status: 'not_connected'/)
  assert.match(dashboard, /Subscription records and server-side subscription payments are not defined/)
  assert.match(subscriptionScreen, /!isPreviewMode[\s\S]*?live subscription and verified payment services are not connected/)
  assert.match(subscriptionScreen, /Subscription activation unavailable/)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const migration = readFileSync(new URL('../supabase/migrations/20261211090000_secure_transport_boarding_tokens.sql', import.meta.url), 'utf8')
const driver = readFileSync(new URL('../src/services/transportDriver.ts', import.meta.url), 'utf8')
const workspace = readFileSync(new URL('../src/features/driver/DriverTransportWorkspace.tsx', import.meta.url), 'utf8')
const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
const authProvider = readFileSync(new URL('../src/features/auth/AuthProvider.tsx', import.meta.url), 'utf8')
const support = readFileSync(new URL('../src/services/supportRequests.ts', import.meta.url), 'utf8')
const supportReplies = readFileSync(new URL('../supabase/migrations/20261211100000_support_request_replies.sql', import.meta.url), 'utf8')
const supportAdmin = readFileSync(new URL('../src/features/admin/AdminSupportManagement.tsx', import.meta.url), 'utf8')

test('confirmed bookings receive unique opaque tokens that passengers retrieve through an owner RPC', () => {
  assert.match(migration, /extensions\.gen_random_bytes\(24\)/i)
  assert.match(migration, /create unique index if not exists transport_bookings_boarding_token_uidx/i)
  assert.match(migration, /new\.status in \('confirmed', 'completed'\)/i)
  assert.match(migration, /b\.passenger_user_id = auth\.uid\(\)[\s\S]*?b\.status = 'confirmed'/i)
  assert.match(migration, /grant execute on function public\.get_my_transport_boarding_token\(uuid\) to authenticated/i)
})

test('driver token verification is assigned-departure scoped and reports payment and boarding eligibility', () => {
  assert.match(migration, /d\.id = p_departure_id and d\.driver_user_id = auth\.uid\(\)/i)
  assert.match(migration, /b\.departure_id = p_departure_id[\s\S]*?b\.boarding_token = nullif\(btrim\(p_token\)/i)
  assert.match(migration, /payment_status text[\s\S]*?boarding_status text[\s\S]*?eligible boolean/i)
  assert.match(migration, /when coalesce\(v_payment_status, ''\) <> 'succeeded'/i)
  assert.match(migration, /when v_booking\.journey_status <> 'not_boarded'/i)
  assert.match(migration, /when v_departure\.status <> 'boarding'/i)
})

test('boarding confirmation rechecks eligibility under row locks and writes the existing event', () => {
  assert.match(migration, /where d\.id = p_departure_id and d\.driver_user_id = auth\.uid\(\)[\s\S]*?for update/i)
  assert.match(migration, /where b\.departure_id = p_departure_id[\s\S]*?for update/i)
  assert.match(migration, /a\.status = 'succeeded'/i)
  assert.match(migration, /journey_status <> 'not_boarded'/i)
  assert.match(migration, /event_type\)[\s\S]*?values \(v_booking\.id, p_departure_id, auth\.uid\(\), 'boarding_verified'\)/i)
  assert.match(driver, /verify_transport_boarding_token/)
  assert.match(driver, /confirm_transport_boarding/)
  assert.match(workspace, /Scan QR code/)
  assert.match(workspace, /Camera permission was denied/)
  assert.match(workspace, /Confirm boarding/)
  assert.match(app, /QRCode\.toString\(qrToken, .*type:'svg'/)
})

test('audit follow-ups guard preview sign-out, render driver notifications, wire support requests, and expose 404 state', () => {
  assert.match(authProvider, /if \(authMode === 'supabase'\) await sureSeatAuth\.signOut\(\)/)
  const driverRender = app.slice(app.indexOf('function renderDriver()'), app.indexOf('function renderAdmin()'))
  assert.match(driverRender, /case 'Notifications'/)
  assert.match(driverRender, /markTransportNotificationsRead/)
  assert.match(app, /sectionSlug && !matchedSection/)
  assert.match(app, /section === 'Not Found'/)
  assert.match(app, /!\['My Trips', 'Home'\]\.includes\(section\)/)
  assert.match(app, /authSnapshot\?\.user\.id/)
  assert.match(support, /from\('support_requests'\)/)
  assert.match(support, /insert\(\{ user_id: input\.userId, topic: input\.topic, message, reply_email: replyEmail \}\)/)
  assert.match(support, /SUP-/)
})

test('support replies use private participant RLS and permission-checked audited staff operations', () => {
  assert.match(supportReplies, /alter table public\.support_request_messages enable row level security/i)
  assert.match(supportReplies, /r\.user_id = auth\.uid\(\)[\s\S]*?current_user_has_permission\('support\.manage'\)/i)
  assert.match(supportReplies, /create or replace function public\.reply_to_support_request/i)
  assert.match(supportReplies, /v_staff := public\.current_user_has_role\('administrator'\)[\s\S]*?current_user_has_permission\('support\.manage'\)/i)
  assert.match(supportReplies, /public\.write_audit_log\([\s\S]*?'support_request\.staff_reply'/i)
  assert.match(supportReplies, /grant execute on function public\.reply_to_support_request\(uuid, text\) to authenticated/i)
  assert.match(supportReplies, /support_requests_notify_staff[\s\S]*?after insert on public\.support_requests/i)
  assert.match(supportReplies, /support_request_messages_notify_participants[\s\S]*?after insert on public\.support_request_messages/i)
  assert.match(supportReplies, /staff_permission_assignments spa[\s\S]*?spa\.permission_code = 'support\.manage'/i)
  assert.match(support, /reply_to_support_request/)
  assert.match(support, /update_support_request/)
  assert.match(supportAdmin, /Send reply/)
  assert.match(supportAdmin, /supportRequestService\.changeStatus/)
})

test('driver workspace exposes a dedicated Boarding Gate with live passenger counts', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const workspace = readFileSync(new URL('../src/features/driver/DriverTransportWorkspace.tsx', import.meta.url), 'utf8')
  assert.match(app, /label: 'Boarding Gate'/)
  assert.match(app, /driverApplicationStatus === 'pending'/)
  assert.match(workspace, /Passengers expected/)
  assert.match(workspace, /Already boarded/)
  assert.match(workspace, /Confirm boarding/)
})

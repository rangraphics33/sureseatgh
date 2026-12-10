import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const functionSource = await readFile(new URL('../supabase/functions/invite-staff/index.ts', import.meta.url), 'utf8')
const adminScreen = await readFile(new URL('../src/features/admin/StaffAccessManagement.tsx', import.meta.url), 'utf8')
const config = await readFile(new URL('../supabase/config.toml', import.meta.url), 'utf8')

test('staff invitation delivery uses the caller JWT for the permission-checked RPC', () => {
  assert.match(functionSource, /Authorization: `Bearer \$\{token\}`/)
  assert.match(functionSource, /userClient\.auth\.getUser\(token\)/)
  assert.match(functionSource, /userClient\.rpc\('issue_admin_invitation'/)
  assert.doesNotMatch(functionSource, /SUPABASE_SERVICE_ROLE_KEY/)
})

test('staff invitation email is sent through Resend without returning the token to the browser', () => {
  assert.match(functionSource, /Deno\.env\.get\('RESEND_API_KEY'\)/)
  assert.match(functionSource, /https:\/\/api\.resend\.com\/emails/)
  assert.match(functionSource, /invitationUrl\.searchParams\.set\('token', invitationToken\)/)
  assert.match(functionSource, /jsonResponse\(200, \{ status: 'sent' \}/)
  assert.doesNotMatch(functionSource, /jsonResponse\(200, \{[^}]*invitationToken/s)
  assert.match(adminScreen, /functions\.invoke\('invite-staff'/)
  assert.doesNotMatch(adminScreen, /issue_admin_invitation|accept-invitation\?token=/)
})

test('staff invitation function requires JWT verification and restricts browser origins', () => {
  assert.match(config, /\[functions\.invite-staff\]\s+verify_jwt = true/)
  assert.match(functionSource, /requestOrigin !== appUrl\.origin/)
  assert.match(functionSource, /RESEND_FROM_EMAIL/)
})

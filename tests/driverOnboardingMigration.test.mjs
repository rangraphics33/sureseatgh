import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const baseMigration = readFileSync(
  new URL('../supabase/migrations/20261109150000_auth_access_foundation.sql', import.meta.url),
  'utf8',
)
const onboardingMigration = readFileSync(
  new URL('../supabase/migrations/20261109210000_driver_onboarding_documents.sql', import.meta.url),
  'utf8',
)
const recoveryMigration = readFileSync(
  new URL('../supabase/migrations/20261211120000_recoverable_driver_onboarding.sql', import.meta.url),
  'utf8',
)
const reviewLifecycle = readFileSync(
  new URL('../supabase/migrations/20261211130000_driver_review_lifecycle.sql', import.meta.url),
  'utf8',
)

test('driver onboarding migration extends the existing application schema', () => {
  assert.match(baseMigration, /create table public\.driver_applications/i)
  assert.match(baseMigration, /experience_years integer not null/i)
  assert.match(baseMigration, /grant insert \(user_id, vehicle_type, experience_years\)/i)
  assert.match(onboardingMigration, /add column if not exists vehicle_registration_number text/i)
  assert.match(onboardingMigration, /grant insert \(vehicle_registration_number\)/i)
  assert.match(onboardingMigration, /create table if not exists public\.driver_application_documents/i)
  assert.match(onboardingMigration, /unique \(application_id, document_type\)/i)
})

test('driver documents remain private and reviewers use the assigned permission', () => {
  assert.match(baseMigration, /'driver-documents', 'driver-documents', false/i)
  assert.match(baseMigration, /driver_documents_read_owner_or_admin[\s\S]*?current_user_has_permission\('drivers\.approve'\)/i)
  assert.match(onboardingMigration, /driver_application_documents_read_owner_or_reviewer[\s\S]*?current_user_has_permission\('drivers\.approve'\)/i)
  assert.match(onboardingMigration, /driver_application_documents_insert_owner[\s\S]*?da\.user_id = auth\.uid\(\)[\s\S]*?da\.status = 'pending'/i)
})

test('driver review RPC blocks self-review and incomplete approvals, then audits decisions', () => {
  assert.match(onboardingMigration, /create or replace function public\.review_driver_application/i)
  assert.match(onboardingMigration, /current_user_has_permission\('drivers\.approve'\)/i)
  assert.match(onboardingMigration, /v_user_id = auth\.uid\(\)/i)
  assert.match(onboardingMigration, /if p_approved and \([\s\S]*?count\(distinct document_type\)[\s\S]*?\) <> 5/i)
  assert.match(onboardingMigration, /insert into public\.user_roles/i)
  assert.match(onboardingMigration, /public\.write_audit_log/i)
})

test('failed driver submissions can clear only their own pending application and recover uploaded paths', () => {
  assert.match(recoveryMigration, /create or replace function public\.discard_my_pending_driver_application/i)
  assert.match(recoveryMigration, /where id = p_application_id and user_id = v_user_id/i)
  assert.match(recoveryMigration, /if v_status <> 'pending'/i)
  assert.match(recoveryMigration, /array_agg\(object_path\)/i)
  assert.match(recoveryMigration, /grant execute on function public\.discard_my_pending_driver_application\(uuid\) to authenticated/i)
  assert.match(readFileSync(new URL('../src/services/auth.ts', import.meta.url), 'utf8'), /discard_my_pending_driver_application/)
})

test('driver decisions require rejection reasons, retain audit records, and notify the applicant', () => {
  assert.match(reviewLifecycle, /add column if not exists rejection_reason text/i)
  assert.match(reviewLifecycle, /review_driver_application_with_reason/i)
  assert.match(reviewLifecycle, /if not p_approved and \(v_reason is null or length\(v_reason\) > 1000\)/i)
  assert.match(reviewLifecycle, /insert into public\.user_roles/i)
  assert.match(reviewLifecycle, /driver_application_approved/)
  assert.match(reviewLifecycle, /driver_application_rejected/)
  assert.match(readFileSync(new URL('../supabase/functions/send-driver-application-review-email/index.ts', import.meta.url), 'utf8'), /RESEND_API_KEY/)
})

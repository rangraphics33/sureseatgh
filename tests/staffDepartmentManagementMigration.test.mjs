import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const migration = readFileSync(new URL('../supabase/migrations/20261212130000_staff_department_management.sql', import.meta.url), 'utf8')
const component = readFileSync(new URL('../src/features/admin/StaffAccessManagement.tsx', import.meta.url), 'utf8')

test('department and staff management reuse existing tables and audit protected changes', () => {
  assert.doesNotMatch(migration, /create\s+table/i)
  assert.match(migration, /current_user_has_permission\('departments\.manage'\)/)
  assert.match(migration, /current_user_has_permission\('staff\.manage'\)/)
  assert.match(migration, /v_action := 'department\.created'/)
  assert.match(migration, /access\.department_assigned/)
  assert.match(migration, /access\.staff_access_revoked/)
  assert.match(migration, /Super Admin access must be managed through a separate protected process/)
  assert.match(component, /from\('departments'\)\.select/)
  assert.match(component, /from\('staff_permissions'\)\.select/)
  assert.match(component, /set_admin_department/)
  assert.match(component, /set_staff_department_assignment/)
  assert.match(component, /revoke_staff_access/)
})

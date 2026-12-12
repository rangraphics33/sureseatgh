import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const migration = readFileSync(new URL('../supabase/migrations/20261212140000_admin_reports.sql', import.meta.url), 'utf8')
const component = readFileSync(new URL('../src/features/admin/AdminReports.tsx', import.meta.url), 'utf8')

test('reports return permission-scoped aggregates and never expose raw payment records', () => {
  assert.match(migration, /create function public\.admin_transport_reports\(p_from date, p_to date\)/)
  assert.match(migration, /current_user_has_permission\('reports\.read'\)/)
  assert.match(migration, /group by b\.status/)
  assert.match(migration, /sum\(pay\.amount_minor\)/)
  assert.match(migration, /revoke all on function public\.admin_transport_reports\(date, date\) from public, anon/)
  assert.doesNotMatch(migration, /returns table \([\s\S]{0,180}(passenger_user_id|provider_reference|email)/i)
  assert.match(component, /admin_transport_reports/)
  assert.match(component, /Export CSV/)
})

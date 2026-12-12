import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const migration = readFileSync(new URL('../supabase/migrations/20261212100000_admin_access_scoping.sql', import.meta.url), 'utf8')

test('admin scoping migration preserves legacy grants and removes administrator-wide helper bypass', () => {
  assert.match(migration, /grant_source[\s\S]*legacy_migration/i)
  assert.match(migration, /ur\.role = 'administrator'/i)
  assert.match(migration, /'legacy_migration'/i)
  assert.match(migration, /create or replace function public\.current_user_has_permission/i)
  assert.match(migration, /create or replace function public\.current_user_has_role/i)
  assert.match(migration, /p_role <> 'administrator'/i)
})

test('department and staff access have persisted tables, RLS, suspension controls, and verified bootstrap', () => {
  for (const table of ['departments', 'department_permissions', 'staff_department_assignments', 'staff_access_profiles']) {
    assert.match(migration, new RegExp(`create table public\\.${table}\\b`, 'i'))
    assert.match(migration, new RegExp(`alter table public\\.${table} enable row level security`, 'i'))
  }
  assert.match(migration, /set_staff_access_status/i)
  assert.match(migration, /email_confirmed_at is not null/i)
})

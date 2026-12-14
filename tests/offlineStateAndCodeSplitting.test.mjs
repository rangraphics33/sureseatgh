import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
const authRouter = readFileSync(new URL('../src/features/auth/AuthRouter.tsx', import.meta.url), 'utf8')

test('offline state is announced in public and authenticated shells without claiming cached data is current', () => {
  assert.match(app, /window\.addEventListener\('online'/)
  assert.match(app, /window\.addEventListener\('offline'/)
  assert.match(app, /role="status" aria-live="polite"/)
  assert.match(app, /Booking, boarding and payment updates need an internet connection\./)
})

test('pending-driver route preferences stay in a lazy-loaded chunk', () => {
  assert.match(authRouter, /const DriverRoutePreferences = lazy\(\(\) => import\('\.\.\/driver\/DriverRoutePreferences\.tsx'\)\)/)
  assert.doesNotMatch(authRouter, /import DriverRoutePreferences from/)
  assert.match(authRouter, /<Suspense fallback=/)
})

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const authScreen = readFileSync(new URL('../src/features/auth/AuthScreen.tsx', import.meta.url), 'utf8')
const authRouter = readFileSync(new URL('../src/features/auth/AuthRouter.tsx', import.meta.url), 'utf8')
const authService = readFileSync(new URL('../src/services/auth.ts', import.meta.url), 'utf8')
const landing = readFileSync(new URL('../src/components/LandingPage.tsx', import.meta.url), 'utf8')

test('driver sign-up starts in the driver portal and continues to the application', () => {
  assert.match(authScreen, /Create your Driver account/)
  assert.match(authScreen, /signupReturnTo = portal === 'driver' \? '\/driver-application'/)
  assert.match(authScreen, /signUp\(email, password, fullName, signupReturnTo\)/)
  assert.match(authScreen, /Create account & continue/)
  assert.match(authScreen, /href="\/driver\/register/)
  assert.match(landing, /href="\/driver\/register">Apply to drive/)
})

test('driver application return path survives Supabase email confirmation', () => {
  assert.match(authService, /auth\/callback\$\{safeReturnTo \? `\?next=/)
  assert.match(authRouter, /pathname === '\/auth\/callback'/)
  assert.match(authRouter, /requested === '\/driver-application'/)
  assert.match(authRouter, /snapshot\.roles\.includes\('passenger'\)/)
})

test('driver application captures vehicle capacity and published route preferences', () => {
  assert.match(authRouter, /Passenger seat capacity/)
  assert.match(authRouter, /DriverRouteSelector selectedRouteIds=\{routeIds\}/)
  assert.match(authRouter, /routeIds,/)
  assert.match(authService, /seating_capacity: input\.seatingCapacity/)
  assert.match(authService, /set_my_transport_route_preferences/)
})

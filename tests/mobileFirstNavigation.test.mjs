import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
const styles = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8')
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
const manifest = readFileSync(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8')

test('passenger and driver mobile tabs expose the four requested destinations', () => {
  assert.match(app, /Passenger:\s*\[\s*\{ label: 'Home', section: 'Home'/)
  assert.match(app, /\{ label: 'Trips', section: 'My Trips'/)
  assert.match(app, /\{ label: 'Plans', section: 'My Subscription'/)
  assert.match(app, /\{ label: 'Account', section: 'Profile & Verification'/)
  assert.match(app, /Driver:\s*\[\s*\{ label: 'Home', section: 'Overview'/)
  assert.match(app, /\{ label: 'Trips', section: 'Assigned Trips'/)
  assert.match(app, /\{ label: 'Earnings', section: 'Earnings'/)
  assert.match(app, /\{ label: 'Account', section: 'Driver Profile'/)
})

test('passenger home search carries route, pickup, destination, date and daypart into booking', () => {
  for (const label of ['Route', 'Pickup point', 'Destination', 'Travel date', 'Departure']) {
    assert.match(app, new RegExp(`>${label}<`))
  }
  assert.match(app, /onClick=\{\(\) => navigate\('Booking'\)\}>\s*<Search \/>See available rides/)
  assert.match(app, /selectedRoute\?\.stops\.slice\(0, -1\)/)
})

test('public landing search hands its selection to sign-in and hydrates the booking form', () => {
  const landing = readFileSync(new URL('../src/components/LandingPage.tsx', import.meta.url), 'utf8')
  assert.match(landing, /className="landing-inline-search" onSubmit=\{continueToBooking\}/)
  assert.match(landing, /new URLSearchParams\(\{ route: selectedRoute\.id, pickup: pickupIndex, dropoff: dropoffIndex, date: travelDate, departure \}\)/)
  assert.match(landing, /\/passenger\/login\?next=\$\{encodeURIComponent\(next\)\}/)
  assert.match(app, /readStopIndexParam\('pickup'\)/)
  assert.match(app, /readStopIndexParam\('dropoff'\)/)
  assert.match(app, /get\('departure'\) === 'Evening'/)
})

test('mobile navigation uses touch-sized tabs and respects viewport safe areas', () => {
  assert.match(styles, /@media \(max-width: 860px\)[\s\S]*?\.mobile-navigation \{ width: 100%/)
  assert.match(styles, /min-height: 48px/)
  assert.match(styles, /env\(safe-area-inset-bottom\)/)
  assert.match(styles, /min-height: 100dvh/)
})

test('admin navigation remains reachable on phones through an accessible drawer', () => {
  assert.match(app, /admin-mobile-menu-toggle" aria-label=\{adminMenuOpen \? 'Close admin navigation' : 'Open admin navigation'\}/)
  assert.match(app, /className="admin-sidebar-scrim" aria-label="Close admin navigation"/)
  assert.match(app, /setAdminMenuOpen\(false\)/)
  assert.match(styles, /\.admin-workspace\.admin-navigation-open \.sidebar/)
})

test('PWA metadata uses SureSeat Ghana branding and enables device safe-area layout', () => {
  assert.match(html, /viewport-fit=cover/)
  assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/)
  assert.equal(JSON.parse(manifest).name, 'SureSeat Ghana')
  assert.equal(JSON.parse(manifest).display, 'standalone')
  assert.match(manifest, /"purpose": "any maskable"/)
})

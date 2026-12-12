import assert from 'node:assert/strict'
import test from 'node:test'
import { buildAuthRedirectUrl, resolveAuthOrigin } from '../src/services/authRedirect.ts'

test('OAuth and reset redirects stay on localhost when production origin is configured', () => {
  assert.equal(resolveAuthOrigin('http://localhost:8080', 'https://sureseat.netlify.app'), 'http://localhost:8080')
  assert.equal(resolveAuthOrigin('http://127.0.0.1:8080', 'https://sureseat.netlify.app'), 'http://127.0.0.1:8080')
  assert.equal(buildAuthRedirectUrl('/auth/callback', { portal: 'passenger' }, 'http://localhost:8080', 'https://sureseat.netlify.app'), 'http://localhost:8080/auth/callback?portal=passenger')
  assert.equal(buildAuthRedirectUrl('/reset-password', {}, 'http://localhost:8080', 'https://sureseat.netlify.app'), 'http://localhost:8080/reset-password')
})

test('production and Netlify preview redirects use the active origin', () => {
  assert.equal(buildAuthRedirectUrl('/auth/callback', { portal: 'admin' }, 'https://deploy-preview-42--sureseat.netlify.app', 'https://sureseat.netlify.app'), 'https://deploy-preview-42--sureseat.netlify.app/auth/callback?portal=admin')
  assert.equal(buildAuthRedirectUrl('/auth/callback', {}, 'https://sureseat.netlify.app', 'https://sureseat.netlify.app'), 'https://sureseat.netlify.app/auth/callback')
})

test('OAuth return route is allowlisted and cannot escape to another site', () => {
  assert.equal(buildAuthRedirectUrl('/auth/callback', { returnTo: '/admin/overview', portal: 'admin' }, 'http://localhost:8080'), 'http://localhost:8080/auth/callback?next=%2Fadmin%2Foverview&portal=admin')
  assert.equal(buildAuthRedirectUrl('/auth/callback', { returnTo: '//attacker.test/path' }, 'http://localhost:8080'), 'http://localhost:8080/auth/callback')
  assert.throws(() => buildAuthRedirectUrl('/unexpected', {}, 'http://localhost:8080'), /not allowed/)
})

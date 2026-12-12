import { getSafeReturnPath } from '../features/auth/access.ts'

export type AuthPortal = 'passenger' | 'driver' | 'admin'

export interface AuthRedirectOptions {
  returnTo?: string | null
  portal?: AuthPortal
}

const callbackRoutes = new Set(['/auth/callback', '/reset-password'])

function isLoopback(hostname: string) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost')
}

function parseOrigin(value: string) {
  try {
    const parsed = new URL(value)
    if (parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') return null
    if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLoopback(parsed.hostname))) {
      return parsed.origin
    }
  } catch {
    return null
  }
  return null
}

/** Keep the active site origin. Localhost always wins over any production build setting. */
export function resolveAuthOrigin(currentOrigin: string, configuredOrigin = '') {
  const current = parseOrigin(currentOrigin)
  if (!current) throw new Error('The current SureSeat origin is invalid for authentication.')
  const currentUrl = new URL(current)
  if (isLoopback(currentUrl.hostname)) return current

  const configured = configuredOrigin.trim() ? parseOrigin(configuredOrigin.trim()) : null
  // A canonical origin is used only when it exactly matches the site currently open.
  // This keeps Netlify deploy previews on their own origin and prevents a production
  // setting from redirecting a local session away from localhost.
  return configured === current ? configured : current
}

export function buildAuthRedirectUrl(
  path: string,
  options: AuthRedirectOptions = {},
  currentOrigin = window.location.origin,
  configuredOrigin = import.meta.env?.VITE_APP_ORIGIN ?? '',
) {
  if (!callbackRoutes.has(path)) throw new Error('This authentication redirect route is not allowed.')
  const origin = resolveAuthOrigin(currentOrigin, configuredOrigin)
  const url = new URL(path, origin)
  if (path === '/auth/callback') {
    const returnTo = getSafeReturnPath(options.returnTo ?? null)
    if (returnTo) url.searchParams.set('next', returnTo)
  }
  if (options.portal) url.searchParams.set('portal', options.portal)
  return url.toString()
}

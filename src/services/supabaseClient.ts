import { createClient, type SupabaseClient } from '@supabase/supabase-js'

export interface SupabaseConfiguration {
  url: string
  publishableKey: string
}

export class SupabaseConfigurationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SupabaseConfigurationError'
  }
}

function getLegacyJwtRole(key: string) {
  const segments = key.split('.')
  if (segments.length !== 3) return null

  try {
    const payload = segments[1].replace(/-/g, '+').replace(/_/g, '/')
    const decoded = JSON.parse(atob(payload)) as { role?: unknown }
    return typeof decoded.role === 'string' ? decoded.role : null
  } catch {
    return null
  }
}

function isServerKey(key: string) {
  return /^sb_secret_/i.test(key) || getLegacyJwtRole(key) === 'service_role'
}

export function resolveSupabaseConfiguration(
  urlValue: string | undefined,
  keyValue: string | undefined,
): SupabaseConfiguration {
  const url = urlValue?.trim()
  const publishableKey = keyValue?.trim()
  if (!url || !publishableKey) {
    const missing = [
      !url && 'VITE_SUPABASE_URL',
      !publishableKey && 'VITE_SUPABASE_PUBLISHABLE_KEY',
    ].filter(Boolean).join(' and ')
    throw new SupabaseConfigurationError(
      `Supabase is not configured. Set ${missing} in the local environment before enabling Supabase features.`,
    )
  }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(url)
  } catch {
    throw new SupabaseConfigurationError('VITE_SUPABASE_URL must be an absolute HTTPS URL.')
  }

  const isLocalHttp = parsedUrl.protocol === 'http:'
    && ['localhost', '127.0.0.1', '[::1]'].includes(parsedUrl.hostname)
  if ((parsedUrl.protocol !== 'https:' && !isLocalHttp)
    || parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
    throw new SupabaseConfigurationError(
      'VITE_SUPABASE_URL must be an HTTPS URL (HTTP is allowed only for a local Supabase instance), without credentials, query, or hash.',
    )
  }

  if (isServerKey(publishableKey)) {
    throw new SupabaseConfigurationError(
      'VITE_SUPABASE_PUBLISHABLE_KEY contains a server-only secret/service-role key. Use a publishable or legacy anon key; never put server keys in Vite environment variables.',
    )
  }
  if (!/^sb_publishable_/i.test(publishableKey) && getLegacyJwtRole(publishableKey) !== 'anon') {
    throw new SupabaseConfigurationError(
      'VITE_SUPABASE_PUBLISHABLE_KEY must be a Supabase publishable key or legacy anon key.',
    )
  }

  return { url: parsedUrl.toString().replace(/\/+$/, ''), publishableKey }
}

/** Block local payment/booking writes against this project's live production DB. */
export function assertDevelopmentProjectIsIsolated(operation: string) {
  if (typeof window === 'undefined') return
  const host = window.location.hostname.toLowerCase()
  const runningLocally = host === 'localhost' || host === '127.0.0.1' || host === '::1'
  if (!runningLocally) return
  let configuredHost: string
  try { configuredHost = new URL(import.meta.env?.VITE_SUPABASE_URL ?? '').hostname.toLowerCase() } catch { return }
  const currentProductionHost = 'uyvnuvukyvfnklpvbscf.supabase.co'
  if (configuredHost === currentProductionHost) {
    throw new Error(`Local ${operation} is disabled while this app uses the production Supabase project. Point VITE_SUPABASE_URL at a separate development project first.`)
  }
}

export const supabaseConfigurationError = (() => {
  try {
    resolveSupabaseConfiguration(
      import.meta.env?.VITE_SUPABASE_URL,
      import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY,
    )
    return null
  } catch (error) {
    return error instanceof Error ? error.message : 'Supabase configuration is invalid.'
  }
})()

let client: SupabaseClient | null = null

const rememberSessionPreference = 'sureseat-auth-remember-session'

const authSessionStorage = {
  getItem(key: string) {
    return window.localStorage.getItem(key) ?? window.sessionStorage.getItem(key)
  },
  setItem(key: string, value: string) {
    const target = window.localStorage.getItem(rememberSessionPreference) === 'false'
      ? window.sessionStorage
      : window.localStorage
    const other = target === window.localStorage ? window.sessionStorage : window.localStorage
    other.removeItem(key)
    target.setItem(key, value)
  },
  removeItem(key: string) {
    window.localStorage.removeItem(key)
    window.sessionStorage.removeItem(key)
  },
}

/** Selects whether the next and current Supabase session survives browser restarts. */
export function setAuthSessionPersistence(remember: boolean) {
  window.localStorage.setItem(rememberSessionPreference, remember ? 'true' : 'false')
  // Supabase's auth token is already loaded before the login form is submitted.
  // Move the current token too, so the checkbox applies immediately.
  const target = remember ? window.localStorage : window.sessionStorage
  const source = remember ? window.sessionStorage : window.localStorage
  for (let index = 0; index < source.length; index += 1) {
    const key = source.key(index)
    if (!key || !key.startsWith('sb-') || !key.endsWith('-auth-token')) continue
    const value = source.getItem(key)
    if (value === null) continue
    target.setItem(key, value)
    source.removeItem(key)
    index -= 1
  }
}

export function getSupabaseClient(): SupabaseClient {
  if (client) return client

  const { url, publishableKey } = resolveSupabaseConfiguration(
    import.meta.env?.VITE_SUPABASE_URL,
    import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY,
  )
  client = createClient(url, publishableKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storage: authSessionStorage,
    },
  })
  return client
}

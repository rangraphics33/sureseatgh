type DiagnosticError = { name?: string; message?: string; code?: string; status?: number }

function redact(value: string) {
  return value
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/(?:sk|pk)_(?:test|live)_[A-Za-z0-9]+/gi, '[payment key]')
}

/**
 * Convert an internal failure into a safe message. The reference can be shared
 * with support; browser diagnostics contain only redacted metadata.
 */
export function toUserFacingError(error: unknown, fallback: string, operation: string): Error {
  const reference = crypto.randomUUID().slice(0, 12).toUpperCase()
  const diagnostic = error && typeof error === 'object' ? error as DiagnosticError : {}
  const safeDiagnostic = {
    reference,
    operation,
    name: diagnostic.name ?? 'Error',
    code: diagnostic.code,
    status: diagnostic.status,
    message: redact(typeof diagnostic.message === 'string' ? diagnostic.message : 'Unknown failure').slice(0, 500),
  }
  if (import.meta.env.DEV) console.error('SureSeat diagnostic', safeDiagnostic)
  return new Error(`${fallback} (Reference ${reference})`)
}

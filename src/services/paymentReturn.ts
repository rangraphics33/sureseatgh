// A return selects a verifier only. The server checks ownership and payment.
export function paymentReturn(url: URL) {
  const params = url.searchParams
  const path = url.pathname.replace(/\/$/, '')
  const trip = path === '/passenger/my-trips' && params.get('payment') === 'return'
  const plan = path === '/passenger/my-subscription' && params.get('subscription_payment') === 'return'
  if (!trip && !plan) return null
  const values = [...params.getAll('reference'), ...params.getAll('trxref')].filter(Boolean)
  const reference = values[0] ?? ''
  if (!/^SS-[a-z0-9-]{20,80}$/i.test(reference) || values.some(value => value !== reference))
    return { kind: 'invalid' } as const
  const isPlan = reference.startsWith('SS-SUB-')
  if (trip && isPlan) {
    const query = new URLSearchParams({ subscription_payment: 'return', reference })
    return { kind: 'redirect', path: '/passenger/my-subscription?' + query } as const
  }
  if (plan !== isPlan) return { kind: 'invalid' } as const
  return { kind: isPlan ? 'subscription' : 'trip', reference } as const
}

export function clearPaymentReturn(original: string) {
  if (window.location.href !== original) return
  const url = new URL(original)
  for (const key of ['payment','subscription_payment','reference','trxref']) url.searchParams.delete(key)
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
}

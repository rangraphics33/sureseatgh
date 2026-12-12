import { createClient } from 'jsr:@supabase/supabase-js@2'
import { applyVerifiedSubscriptionTransaction, corsHeaders, getPaystackSecret, getServiceClient, jsonResponse, verifyPaystackReference } from '../_shared/paystack.ts'

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return jsonResponse(405, { error: 'Method not allowed.' })
  try {
    const token = request.headers.get('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]
    const url = Deno.env.get('SUPABASE_URL')
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
    const baseUrl = Deno.env.get('APP_BASE_URL')
    if (!token || !url || !anonKey) return jsonResponse(401, { error: 'Sign in to pay for a subscription.' })
    if (!baseUrl) return jsonResponse(503, { error: 'Subscription payment return URL is not configured.' })
    const userClient = createClient(url, anonKey, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } })
    const { data: userResult, error: userError } = await userClient.auth.getUser(token)
    if (userError || !userResult.user) return jsonResponse(401, { error: 'Your session has expired. Sign in again.' })
    const body = await request.json().catch(() => null) as { subscriptionId?: unknown } | null
    if (typeof body?.subscriptionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.subscriptionId)) return jsonResponse(400, { error: 'A valid subscription purchase is required.' })
    const callback = new URL('/passenger/my-subscription', baseUrl)
    callback.searchParams.set('subscription_payment', 'return')
    const service = getServiceClient()
    const reference = `SS-SUB-${crypto.randomUUID()}`
    const { data, error } = await service.rpc('reserve_transport_subscription_payment', {
      p_passenger_user_id: userResult.user.id, p_subscription_id: body.subscriptionId, p_provider_reference: reference,
    })
    if (error) return jsonResponse(409, { error: error.message })
    const attempt = Array.isArray(data) ? data[0] : data
    if (!attempt?.provider_reference) return jsonResponse(503, { error: 'Subscription payment could not be prepared.' })
    const secret = getPaystackSecret()
    if (attempt.authorization_url) {
      const verified = await verifyPaystackReference(attempt.provider_reference, secret)
      if (verified.found && verified.transaction?.status === 'success') {
        const result = await applyVerifiedSubscriptionTransaction(service, attempt.provider_reference, verified.transaction, true)
        return jsonResponse(200, { status: result?.payment_status ?? 'succeeded', reference: attempt.provider_reference })
      }
      if (attempt.attempt_status === 'failed') return jsonResponse(409, { error: 'This payment attempt failed. Start a new subscription purchase to retry.' })
      return jsonResponse(200, { authorizationUrl: attempt.authorization_url, reference: attempt.provider_reference })
    }
    const prior = await verifyPaystackReference(attempt.provider_reference, secret)
    if (prior.found && prior.transaction?.status === 'success') {
      const result = await applyVerifiedSubscriptionTransaction(service, attempt.provider_reference, prior.transaction, true)
      return jsonResponse(200, { status: result?.payment_status ?? 'succeeded', reference: attempt.provider_reference })
    }
    if (attempt.attempt_status === 'failed') return jsonResponse(409, { error: 'This payment attempt failed. Start a new subscription purchase to retry.' })
    if (!Number.isSafeInteger(Number(attempt.amount_minor)) || Number(attempt.amount_minor) <= 0 || attempt.currency !== 'GHS') {
      return jsonResponse(409, { error: 'The saved package price is invalid. Contact support before paying.' })
    }
    const response = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ email: userResult.user.email, amount: String(attempt.amount_minor), currency: 'GHS', reference: attempt.provider_reference, callback_url: callback.toString(), metadata: { subscription_id: body.subscriptionId, source: 'sureseat_transport_subscription' } }),
      signal: AbortSignal.timeout(12_000),
    })
    const payload = await response.json().catch(() => null) as { status?: boolean; data?: { authorization_url?: string; reference?: string } } | null
    if (!response.ok || !payload?.status || !payload.data?.authorization_url || payload.data.reference !== attempt.provider_reference) {
      return jsonResponse(502, { error: 'Checkout could not be confirmed. Retry shortly; do not create another package.' })
    }
    const { error: saveError } = await service.rpc('set_transport_subscription_checkout', { p_provider_reference: attempt.provider_reference, p_authorization_url: payload.data.authorization_url })
    if (saveError) console.error('Could not save package checkout URL', saveError.message)
    return jsonResponse(200, { authorizationUrl: payload.data.authorization_url, reference: attempt.provider_reference })
  } catch (error) {
    console.error('initialize-transport-subscription-payment failed', error instanceof Error ? error.message : 'unknown error')
    return jsonResponse(503, { error: 'Subscription checkout is temporarily unavailable. The subscription remains inactive until verified payment.' })
  }
})

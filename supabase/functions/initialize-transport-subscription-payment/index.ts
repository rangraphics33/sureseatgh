import { createClient } from 'jsr:@supabase/supabase-js@2'
import { syncCustomer, getPaystackDomain, applyVerifiedSubscriptionTransaction, checkoutEnabled, trustedCheckout, corsHeaders, getPaystackSecret, getServiceClient, jsonResponse, verifyPaystackReference } from '../_shared/paystack.ts'

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return jsonResponse(405, { error: 'Method not allowed.' })
  try {
    const token = request.headers.get('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]
    const url = Deno.env.get('SUPABASE_URL')
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
    if (!token || !url || !anonKey) return jsonResponse(401, { error: 'Sign in to verify payment.' })
    const userClient = createClient(url, anonKey, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } })
    const { data: userResult, error: userError } = await userClient.auth.getUser(token)
    if (userError || !userResult.user) return jsonResponse(401, { error: 'Your session has expired. Sign in again.' })
    const body = await request.json()
    if (!body || 'mobileTest' in body || 'mode' in body) return jsonResponse(400, {error: 'Update your application.'})
    const secret = getPaystackSecret()
    const mode = getPaystackDomain(secret)
    const service = getServiceClient()
    const config = await service.rpc('transport_payment_environment')
    if (config.error || config.data !== mode) throw new Error('Payment database mismatch.')
    const id = body.subscriptionId
    const validId = typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id)
    if (!checkoutEnabled()) return jsonResponse(503, {error: 'Checkout is paused.'})
    if (!validId || !userResult.user.email) return jsonResponse(400, {error: 'Valid reservation and account email required.'})
    const mobile = body.platform === 'mobile'
    const baseUrl = Deno.env.get('APP_BASE_URL')?.replace(/\/$/, '')
    if (baseUrl !== (mode === 'live' ? 'https://sureseat.netlify.app' : 'http://localhost:5173')) throw new Error('Invalid return origin.')
    const callback = mobile ? new URL('/functions/v1/verify-transport-payment', url)
      : new URL('/passenger/my-subscription', baseUrl)
    if (mobile) callback.searchParams.set('payment', 'mobile-return-plan')
    else callback.searchParams.set('subscription_payment', 'return')
    const prefix = 'SS-SUB-' + (mobile ? 'mobile-' : '') + mode + '-'
    const reference = prefix + crypto.randomUUID()
    const { data, error } = await service.rpc('reserve_transport_subscription_payment', {
      p_passenger_user_id: userResult.user.id, p_subscription_id: id, p_provider_reference: reference,
    })
    const attempt = Array.isArray(data) ? data[0] : data
    if (error || !attempt?.provider_reference?.startsWith(prefix)) return jsonResponse(409, {error:'Check the original reservation and payment platform.'})
    const amount = Number(attempt.amount_minor)
    if (!Number.isSafeInteger(amount) || amount <= 0 || attempt.currency !== 'GHS') throw new Error('Invalid fare.')
    if (attempt.provider_reference !== reference) {
      const original = attempt.provider_reference
      const prior = await verifyPaystackReference(original, secret)
      if (prior.transaction && prior.providerStatus === 'success') {
        const result = await applyVerifiedSubscriptionTransaction(service, original, prior.transaction, true)
        return jsonResponse(200, { status: result?.payment_status ?? 'pending', reference: original })
      }
      if (prior.providerStatus === 'ongoing' && prior.transaction?.amount === amount && prior.transaction.currency === 'GHS'
        && attempt.attempt_status === 'checkout_ready' && trustedCheckout(attempt.authorization_url)) {
        return jsonResponse(200, {authorizationUrl: attempt.authorization_url, reference: original})
      }
      return jsonResponse(200, {status: 'pending', reference: original})
    }
    const response = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: userResult.user.email, amount: String(amount), currency: 'GHS',
        reference: attempt.provider_reference, callback_url: callback.toString(), metadata: { subscription_id: id, source: mobile ? 'mobile' : 'web' } }),
    })
    const payload = await response.json()
    if (!response.ok || payload?.status !== true || payload.data?.reference !== reference
      || !trustedCheckout(payload.data.authorization_url)) throw new Error('Invalid checkout response.')
    const { error: saveError } = await service.rpc('set_transport_subscription_checkout', {
      p_provider_reference: reference, p_authorization_url: payload.data.authorization_url,
    })
    if (saveError) throw saveError
    const sync = syncCustomer(service,secret,userResult.user.id,userResult.user.email).then(ok=>{
      if(!ok)console.warn('Customer sync pending. Retry on next checkout.')
    })
    if(typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(sync)
    else await sync
    return jsonResponse(200, {authorizationUrl: payload.data.authorization_url, reference})
  } catch {
    return jsonResponse(503, {error: 'Check payment status again before paying.'})
  }
})

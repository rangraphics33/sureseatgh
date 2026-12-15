import { createClient } from 'jsr:@supabase/supabase-js@2'
import { getPaystackDomain, applyVerifiedTransaction, checkoutEnabled, corsHeaders, getPaystackSecret, getServiceClient, jsonResponse, verifyPaystackReference } from '../_shared/paystack.ts'

Deno.serve(async (request) => {
  if (request.method === 'GET' && new URL(request.url).searchParams.get('payment') === 'mobile-return-plan') {
    return new Response(null, { status: 302, headers: { Location: 'sureseat://payment-return?tab=Plans', 'Cache-Control': 'no-store' } })
  }
  if (request.method === 'GET' && new URL(request.url).searchParams.get('payment') === 'mobile-return') {
    return new Response(null, { status: 302, headers: { Location: 'sureseat://payment-return', 'Cache-Control': 'no-store' } })
  }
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
    const id = body.bookingId
    const validId = typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id)
    if (body.preflight === true) return jsonResponse(200, {ready: true, initiationEnabled: checkoutEnabled()})
    const hasReference = typeof body.reference === 'string' && /^SS-[a-z0-9-]{20,80}$/i.test(body.reference)
    if ((!validId && !hasReference) || (id !== undefined && !validId) || (body.reference !== undefined && !hasReference))
      return jsonResponse(400, {error: 'Invalid payment identifier.'})
    let query = service.from('transport_payment_attempts').select('provider_reference,payment_environment,status,booking_id')
      .eq('passenger_user_id', userResult.user.id)
    if (validId) query = query.eq('booking_id', id)
    if (hasReference) query = query.eq('provider_reference', body.reference)
    const { data: attempt, error } = await query.maybeSingle()
    if (error) throw error
    if (!attempt) return hasReference ? jsonResponse(404, {error: 'Payment unavailable.'})
      : jsonResponse(200, {status: 'not_started', bookingStatus: 'pending_payment'})
    if (attempt.payment_environment !== mode) return jsonResponse(409, {error: 'Payment requires manual review.'})
    const reference = attempt.provider_reference
    const verified = await verifyPaystackReference(reference, secret)
    if (!verified.transaction || !['success','failed','abandoned','reversed'].includes(verified.providerStatus ?? '')) {
      return jsonResponse(200, {reference, bookingStatus: 'pending_payment',
        status: verified.providerStatus === 'ongoing' && attempt.status === 'checkout_ready' ? 'checkout_ready' : 'pending'})
    }
    if (verified.providerStatus !== 'success') {
      const {error: failed} = await service.rpc('fail_transport_payment_attempt', {
        p_provider_reference: reference, p_failure_code: 'provider_' + verified.providerStatus,
      })
      if (failed) throw failed
      return jsonResponse(200, {reference, status:'failed', bookingStatus:'pending_payment'})
    }
    const result = await applyVerifiedTransaction(service, reference, verified.transaction, true)
    return jsonResponse(200, {reference, status: result?.payment_status ?? 'pending', bookingId: attempt.booking_id, bookingStatus: result?.booking_status})
  } catch {
    return jsonResponse(503, {error: 'Check payment status again before paying.'})
  }
})

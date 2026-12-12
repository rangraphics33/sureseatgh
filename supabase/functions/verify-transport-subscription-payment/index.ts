import { createClient } from 'jsr:@supabase/supabase-js@2'
import { applyVerifiedSubscriptionTransaction, corsHeaders, getPaystackSecret, getServiceClient, jsonResponse, verifyPaystackReference } from '../_shared/paystack.ts'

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
    const body = await request.json().catch(() => null) as { reference?: unknown } | null
    if (typeof body?.reference !== 'string' || !/^SS-SUB-[0-9a-f-]{36}$/i.test(body.reference)) return jsonResponse(400, { error: 'Subscription payment reference is invalid.' })
    const service = getServiceClient()
    const { data: attempt, error } = await service.from('transport_subscription_payment_attempts').select('provider_reference').eq('passenger_user_id', userResult.user.id).eq('provider_reference', body.reference).maybeSingle()
    if (error) throw new Error('Could not load subscription payment attempt.')
    if (!attempt) return jsonResponse(404, { error: 'This payment does not belong to your account.' })
    const verified = await verifyPaystackReference(attempt.provider_reference, getPaystackSecret())
    if (!verified.found || !verified.transaction) return jsonResponse(200, { status: 'pending', subscriptionStatus: 'pending_payment' })
    const result = await applyVerifiedSubscriptionTransaction(service, attempt.provider_reference, verified.transaction, verified.providerStatus === 'success')
    return jsonResponse(200, { status: result?.payment_status ?? 'pending', subscriptionStatus: result?.subscription_status ?? 'pending_payment' })
  } catch (error) {
    console.error('verify-transport-subscription-payment failed', error instanceof Error ? error.message : 'unknown error')
    return jsonResponse(503, { error: 'Payment status could not be verified. The subscription remains inactive until the server confirms it.' })
  }
})

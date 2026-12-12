import { createClient } from 'jsr:@supabase/supabase-js@2'
import { corsHeaders, getServiceClient, jsonResponse } from '../_shared/paystack.ts'

function getPaystackSecret() {
  const key = Deno.env.get('PAYSTACK_SECRET_KEY') ?? ''
  if (!key.startsWith('sk_test_') && !key.startsWith('sk_live_')) throw new Error('Paystack credentials are not configured.')
  return key
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return jsonResponse(405, { error: 'Method not allowed.' })
  try {
    const token = request.headers.get('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]
    const url = Deno.env.get('SUPABASE_URL')
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
    if (!token || !url || !anonKey) return jsonResponse(401, { error: 'Sign in to process this refund.' })
    const userClient = createClient(url, anonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data: userResult, error: userError } = await userClient.auth.getUser(token)
    if (userError || !userResult.user) return jsonResponse(401, { error: 'Your session has expired. Sign in again.' })
    const { data: authorized, error: permissionError } = await userClient.rpc('current_user_has_permission', { p_permission_code: 'refunds.manage' })
    if (permissionError || authorized !== true) return jsonResponse(403, { error: 'You do not have permission to process refunds.' })
    const body = await request.json().catch(() => null) as { refundId?: unknown } | null
    if (typeof body?.refundId !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.refundId)) return jsonResponse(400, { error: 'A valid refund request is required.' })

    const secret = getPaystackSecret()
    const service = getServiceClient()
    const expectedDomain = secret.startsWith('sk_test_') ? 'test' : 'live'
    const { data: preflight, error: preflightError } = await service.from('transport_refunds')
      .select('provider_domain,currency,amount_minor,status').eq('id', body.refundId).maybeSingle()
    if (preflightError || !preflight) return jsonResponse(404, { error: 'Refund request not found.' })
    if (preflight.provider_domain !== expectedDomain || preflight.currency !== 'GHS'
      || !Number.isSafeInteger(Number(preflight.amount_minor)) || Number(preflight.amount_minor) <= 0) {
      return jsonResponse(409, { error: 'This request does not match the configured Paystack account.' })
    }
    const { data, error } = await service.rpc('claim_transport_refund', { p_refund_id: body.refundId })
    if (error) return jsonResponse(409, { error: 'This refund is not approved for processing.' })
    const refund = Array.isArray(data) ? data[0] : data
    if (!refund?.provider_refund_reference || refund.provider_domain !== expectedDomain
      || refund.currency !== 'GHS' || !Number.isSafeInteger(Number(refund.amount_minor)) || Number(refund.amount_minor) <= 0) {
      return jsonResponse(409, { error: 'This request does not match the configured Paystack account.' })
    }

    const headers = { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json', Accept: 'application/json' }
    const response = await fetch('https://api.paystack.co/refund', {
      method: 'POST', headers,
      body: JSON.stringify({
        transaction: refund.transaction_reference,
        amount: Number(refund.amount_minor),
        currency: 'GHS',
        customer_note: String(refund.reason).slice(0, 500),
        merchant_note: `SureSeat test refund ${body.refundId}`,
        reference: refund.provider_refund_reference,
      }),
      signal: AbortSignal.timeout(12_000),
    }).catch(() => null)

    let payload: { status?: boolean; message?: string; data?: { id?: number | string; status?: string; reference?: string } } | null = null
    if (response) payload = await response.json().catch(() => null)
    if (!response || response.status === 409) {
      // A timeout or retry may follow a successful create call. Reuse Paystack's
      // unique merchant reference to retrieve the original result idempotently.
      const lookup = await fetch(`https://api.paystack.co/refund?reference=${encodeURIComponent(refund.provider_refund_reference)}`, {
        headers, signal: AbortSignal.timeout(12_000),
      }).catch(() => null)
      const lookupPayload = lookup ? await lookup.json().catch(() => null) as { status?: boolean; data?: { id?: number | string; status?: string; reference?: string }[] | { id?: number | string; status?: string; reference?: string } } | null : null
      const existing = Array.isArray(lookupPayload?.data) ? lookupPayload.data[0] : lookupPayload?.data
      if (lookup?.ok && lookupPayload?.status && existing?.reference === refund.provider_refund_reference) {
        payload = { status: true, data: existing }
      }
    }
    if (!payload?.status || !payload.data || payload.data.reference !== refund.provider_refund_reference) {
      if (response && !response.ok && response.status !== 409) {
        console.error('Paystack refund creation returned an error', response.status)
      }
      // Leave it processing after an ambiguous network result. A retry will
      // query the same provider reference instead of creating another refund.
      return jsonResponse(202, { status: 'processing', message: 'Refund status is being confirmed with Paystack.' })
    }

    const providerRefundId = payload.data.id == null ? null : String(payload.data.id)
    const { error: recordError } = await service.rpc('record_transport_refund_result', {
      p_provider_refund_reference: refund.provider_refund_reference,
      p_provider_status: payload.data.status ?? 'pending',
      p_provider_refund_id: providerRefundId,
      p_failure_code: payload.data.status === 'failed' ? 'provider_failed' : null,
    })
    if (recordError) {
      console.error('Verified Paystack refund could not be saved', recordError.code ?? 'unknown')
      return jsonResponse(202, { status: 'processing', message: 'Paystack received the refund request; status synchronization is pending.' })
    }
    return jsonResponse(200, { status: payload.data.status ?? 'pending' })
  } catch (error) {
    console.error('process-transport-refund failed', error instanceof Error ? error.message : 'unknown error')
    return jsonResponse(503, { error: 'Refund processing is temporarily unavailable. Check the refund status before retrying.' })
  }
})

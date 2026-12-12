import { getPaystackSecret, getServiceClient, jsonResponse, verifyPaystackReference, verifyPaystackWebhook, applyVerifiedTransaction, applyVerifiedSubscriptionTransaction } from '../_shared/paystack.ts'

Deno.serve(async (request) => {
  if (request.method !== 'POST') return jsonResponse(405, { error: 'Method not allowed.' })
  try {
    const rawBody = new Uint8Array(await request.arrayBuffer())
    if (rawBody.length > 256_000) return jsonResponse(413, { error: 'Webhook payload too large.' })
    if (!await verifyPaystackWebhook(rawBody, request.headers)) return jsonResponse(401, { error: 'Invalid Paystack signature.' })
    const event = JSON.parse(new TextDecoder().decode(rawBody)) as {
      event?: string
      data?: { reference?: unknown }
    }
    if (typeof event.data?.reference === 'string' && event.event?.startsWith('refund.')) {
      const reference = event.data.reference
      const service = getServiceClient()
      const secret = getPaystackSecret()
      const lookup = await fetch(`https://api.paystack.co/refund?reference=${encodeURIComponent(reference)}`, {
        headers: { Authorization: `Bearer ${secret}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(12_000),
      })
      const payload = await lookup.json().catch(() => null) as {
        status?: boolean
        data?: { id?: number | string; reference?: string; status?: string; domain?: string }
          | { id?: number | string; reference?: string; status?: string; domain?: string }[]
      } | null
      const refund = Array.isArray(payload?.data) ? payload.data[0] : payload?.data
      if (!lookup.ok || !payload?.status || !refund || refund.reference !== reference || refund.domain !== (secret.startsWith('sk_test_') ? 'test' : 'live')) {
        return jsonResponse(503, { error: 'Paystack refund verification is temporarily unavailable.' })
      }
      const { error: recordError } = await service.rpc('record_transport_refund_result', {
        p_provider_refund_reference: reference,
        p_provider_status: refund.status ?? event.event?.replace('refund.', '') ?? 'pending',
        p_provider_refund_id: refund.id == null ? null : String(refund.id),
        p_failure_code: refund.status === 'failed' ? 'provider_failed' : null,
      })
      if (recordError) throw new Error('Could not synchronize the verified refund update.')
      return new Response(null, { status: 200 })
    }
    if (event.event !== 'charge.success' || typeof event.data?.reference !== 'string') {
      return new Response(null, { status: 200 })
    }

    const service = getServiceClient()
    const reference = event.data.reference
    if (reference.startsWith('SS-SUB-')) {
      const { data: subscriptionAttempt, error: subscriptionError } = await service.from('transport_subscription_payment_attempts')
        .select('provider_reference').eq('provider_reference', reference).maybeSingle()
      if (subscriptionError) throw new Error('Could not load subscription payment attempt.')
      if (!subscriptionAttempt) return new Response(null, { status: 200 })
      const verifiedSubscription = await verifyPaystackReference(reference, getPaystackSecret())
      if (!verifiedSubscription.found || !verifiedSubscription.transaction || verifiedSubscription.providerStatus !== 'success') {
        return jsonResponse(503, { error: 'Paystack transaction verification is temporarily unavailable.' })
      }
      await applyVerifiedSubscriptionTransaction(service, reference, verifiedSubscription.transaction, true)
      return new Response(null, { status: 200 })
    }

    const { data: attempt, error } = await service.from('transport_payment_attempts')
      .select('provider_reference').eq('provider_reference', reference).maybeSingle()
    if (error) throw new Error('Could not load payment attempt.')
    if (!attempt) return new Response(null, { status: 200 })

    // Treat webhook data as a notification only. Independently verify the
    // transaction with Paystack before changing payment or booking status.
    const verified = await verifyPaystackReference(reference, getPaystackSecret())
    if (!verified.found || !verified.transaction || verified.providerStatus !== 'success') {
      return jsonResponse(503, { error: 'Paystack transaction verification is temporarily unavailable.' })
    }
    await applyVerifiedTransaction(service, reference, verified.transaction, true)
    return new Response(null, { status: 200 })
  } catch (error) {
    console.error('paystack-transport-webhook failed', error instanceof Error ? error.message : 'unknown error')
    return jsonResponse(503, { error: 'Webhook processing failed; Paystack may retry this event.' })
  }
})

import { getPaystackDomain, getPaystackSecret, getServiceClient, jsonResponse, verifyPaystackReference, verifyPaystackWebhook, applyVerifiedTransaction, applyVerifiedSubscriptionTransaction } from '../_shared/paystack.ts'

Deno.serve(async (request) => {
  if (request.method !== 'POST') return jsonResponse(405, { error: 'Method not allowed.' })
  // Record only controlled categories. Never log request headers, references or provider payloads.
  let stage = 'credentials'
  const failure = (status: number, reason: string, message: string) => {
    console.warn('paystack-webhook', status, reason)
    return jsonResponse(status, { error: message })
  }
  try {
    const mode = getPaystackDomain(getPaystackSecret())
    stage = 'signature'
    const rawBody = new Uint8Array(await request.arrayBuffer())
    if (rawBody.length > 256_000) return jsonResponse(413, { error: 'Webhook payload too large.' })
    if (!await verifyPaystackWebhook(rawBody, request.headers)) {
      const modern = request.headers.has('paystack-signature')
      const reason = modern
        ? (Deno.env.get('PAYSTACK_WEBHOOK_SECRET')?.startsWith('whsec_') ? 'current_signature_invalid' : 'signing_secret_unconfigured')
        : (request.headers.has('x-paystack-signature') ? 'legacy_signature_invalid' : 'unsigned')
      return failure(401, reason, 'Invalid Paystack signature.')
    }
    stage = 'database_environment'
    const config = await getServiceClient().rpc('transport_payment_environment')
    if (config.error || config.data !== mode) throw new Error('Payment environment unavailable.')
    let event
    try {
      event = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(rawBody))
    } catch {
      return failure(400, 'invalid_json', 'Invalid event.')
    }
    if (typeof event?.event !== 'string') return failure(400, 'missing_type', 'Invalid event.')
    if (event.event === 'ping') {
      console.info('paystack-webhook', 200, request.headers.has('paystack-signature') ? 'signed_ping_current' : 'signed_ping_legacy')
      return new Response(null, {status:200})
    }
    if (event.event === 'charge.success' && (typeof event.data?.reference !== 'string' || !event.data.reference.trim()))
      return failure(400, 'missing_reference', 'Missing transaction reference.')
    stage = 'refund_lookup'
    if (typeof event.data?.reference === 'string' && event.event?.startsWith('refund.')) {
      const reference = event.data.reference
      const service = getServiceClient()
      const secret = getPaystackSecret()
      const {data: local, error} = await service.from('transport_refunds').select('id')
        .eq('provider_refund_reference', reference).eq('provider_domain', mode).maybeSingle()
      if (error) throw error
      if (!local) return new Response(null, {status: 200})
      stage = 'refund_verification'
      const lookup = await fetch(`https://api.paystack.co/refund?reference=${encodeURIComponent(reference)}`, {
        redirect: 'error',
        headers: { Authorization: `Bearer ${secret}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(12_000),
      })
      const payload = await lookup.json().catch(() => null) as {
        status?: boolean
        data?: { id?: number | string; reference?: string; status?: string; domain?: string }
          | { id?: number | string; reference?: string; status?: string; domain?: string }[]
      } | null
      const refund = Array.isArray(payload?.data) ? payload.data[0] : payload?.data
      if (!lookup.ok || !payload?.status || !refund || refund.reference !== reference || refund.domain !== mode) {
        return failure(503, stage, 'Paystack refund verification is temporarily unavailable.')
      }
      stage = 'refund_record'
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
    stage = 'attempt_lookup'
    if (reference.startsWith('SS-SUB-')) {
      const { data: subscriptionAttempt, error: subscriptionError } = await service.from('transport_subscription_payment_attempts')
        .select('provider_reference').eq('payment_environment', mode).eq('provider_reference', reference).maybeSingle()
      if (subscriptionError) throw new Error('Could not load subscription payment attempt.')
      if (!subscriptionAttempt) return new Response(null, { status: 200 })
      stage = 'subscription_verification'
      const verifiedSubscription = await verifyPaystackReference(reference, getPaystackSecret())
      if (!verifiedSubscription.found || !verifiedSubscription.transaction || verifiedSubscription.providerStatus !== 'success') {
        return failure(503, stage, 'Paystack transaction verification is temporarily unavailable.')
      }
      stage = 'subscription_confirmation'
      await applyVerifiedSubscriptionTransaction(service, reference, verifiedSubscription.transaction, true)
      return new Response(null, { status: 200 })
    }

    const { data: attempt, error } = await service.from('transport_payment_attempts')
      .select('provider_reference').eq('payment_environment', mode).eq('provider_reference', reference).maybeSingle()
    if (error) throw new Error('Could not load payment attempt.')
    if (!attempt) return new Response(null, { status: 200 })

    // Treat webhook data as a notification only. Independently verify the
    // transaction with Paystack before changing payment or booking status.
    stage = 'trip_verification'
    const verified = await verifyPaystackReference(reference, getPaystackSecret())
    if (!verified.found || !verified.transaction || verified.providerStatus !== 'success') {
      return failure(503, stage, 'Paystack transaction verification is temporarily unavailable.')
    }
    stage = 'trip_confirmation'
    await applyVerifiedTransaction(service, reference, verified.transaction, true)
    return new Response(null, { status: 200 })
  } catch {
    return failure(503, stage, 'Webhook processing failed. Paystack may retry this event.')
  }
})

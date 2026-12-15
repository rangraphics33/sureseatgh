import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2'

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

export function jsonResponse(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

export function getServiceClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !serviceKey) throw new Error('Supabase payment service is not configured.')
  return createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
}

export function getPaystackSecret(): string {
  const key = Deno.env.get('PAYSTACK_SECRET_KEY') ?? ''
  const mode = Deno.env.get('PAYSTACK_MODE')
  const project = new URL(Deno.env.get('SUPABASE_URL') ?? '').hostname
  const production = project === 'uyvnuvukyvfnklpvbscf.supabase.co'
  if (!/^sk_(test|live)_[a-zA-Z0-9]{20,}$/.test(key) || mode !== getPaystackDomain(key)
    || production !== (mode === 'live')) throw new Error('Payment configuration mismatch.')
  return key
}

export function getPaystackDomain(key: string): 'test' | 'live' {
  if (key.startsWith('sk_test_')) return 'test'
  if (key.startsWith('sk_live_')) return 'live'
  throw new Error('Paystack secret key does not identify a supported payment domain.')
}

export async function verifyPaystackReference(reference: string, secret: string) {
  const response = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
    redirect: 'error',
    headers: { Authorization: `Bearer ${secret}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(12_000),
  })
  const payload = await response.json().catch(() => null) as {
    status?: boolean
    message?: string
    data?: {
      id?: number | string
      status?: string
      reference?: string
      amount?: number
      currency?: string
      domain?: string
      channel?: string
    }
  } | null
  if (!response.ok || payload?.status !== true || !payload.data) {
    return { found: false as const, providerStatus: null, transaction: null }
  }
  if (payload.data.reference !== reference || payload.data.domain !== getPaystackDomain(secret)
    || !/^\d+$/.test(String(payload.data.id)) || (typeof payload.data.id === 'number' && !Number.isSafeInteger(payload.data.id))) {
    throw new Error('Invalid verification response.')
  }
  return { found: true as const, providerStatus: payload.data.status ?? null, transaction: payload.data }
}

export async function applyVerifiedTransaction(
  service: SupabaseClient,
  reference: string,
  transaction: NonNullable<Awaited<ReturnType<typeof verifyPaystackReference>>['transaction']>,
  providerSaysSuccess: boolean,
) {
  if (transaction.reference !== reference) throw new Error('Paystack returned a mismatched payment reference.')
  if (providerSaysSuccess !== (transaction.status === 'success')) throw new Error('Unexpected provider status.')
  const configuredDomain = getPaystackDomain(getPaystackSecret())
  if (transaction.domain !== configuredDomain) throw new Error('Paystack transaction domain does not match the configured secret key.')
  const { data, error } = await service.rpc('confirm_transport_booking_payment', {
    p_provider_reference: reference,
    p_provider_transaction_id: String(transaction.id ?? ''),
    p_amount_minor: Number.isSafeInteger(transaction.amount) ? transaction.amount : -1,
    p_currency: transaction.currency ?? '',
    p_provider_domain: transaction.domain ?? '',
    p_provider_says_success: providerSaysSuccess,
  })
  if (error) throw new Error(`Could not update verified booking payment: ${error.message}`)
  if (providerSaysSuccess) {
    const table = reference.startsWith('SS-SUB-') ? 'transport_subscription_payment_attempts' : 'transport_payment_attempts'
    const { error: channelError } = await service.from(table).update({
      payment_method: transaction.channel && /^[a-z_]{1,32}$/.test(transaction.channel) ? transaction.channel : undefined,
      verified_amount_minor: Number.isSafeInteger(transaction.amount) ? transaction.amount : null,
      verified_currency: /^[A-Z]{3}$/.test(transaction.currency ?? '') ? transaction.currency : null,
    })
      .eq('provider_reference', reference).eq('provider_domain', configuredDomain).eq('provider_transaction_id', String(transaction.id))
    if (channelError) throw new Error('Could not record payment channel.')
  }
  const result = Array.isArray(data) ? data[0] : data
  return result as { payment_status: string; booking_status: string } | null
}

export async function applyVerifiedSubscriptionTransaction(
  service: SupabaseClient,
  reference: string,
  transaction: NonNullable<Awaited<ReturnType<typeof verifyPaystackReference>>['transaction']>,
  providerSaysSuccess: boolean,
) {
  if (transaction.reference !== reference) throw new Error('Paystack returned a mismatched subscription payment reference.')
  if (providerSaysSuccess !== (transaction.status === 'success')) throw new Error('Unexpected provider status.')
  const configuredDomain = getPaystackDomain(getPaystackSecret())
  if (transaction.domain !== configuredDomain) throw new Error('Paystack transaction domain does not match the configured secret key.')
  const { data, error } = await service.rpc('confirm_transport_subscription_payment', {
    p_provider_reference: reference,
    p_provider_transaction_id: String(transaction.id ?? ''),
    p_amount_minor: Number.isSafeInteger(transaction.amount) ? transaction.amount : -1,
    p_currency: transaction.currency ?? '',
    p_provider_domain: transaction.domain ?? '',
    p_provider_says_success: providerSaysSuccess,
  })
  if (error) throw new Error(`Could not update verified subscription payment: ${error.message}`)
  if (providerSaysSuccess) {
    const table = reference.startsWith('SS-SUB-') ? 'transport_subscription_payment_attempts' : 'transport_payment_attempts'
    const { error: channelError } = await service.from(table).update({
      payment_method: transaction.channel && /^[a-z_]{1,32}$/.test(transaction.channel) ? transaction.channel : undefined,
      verified_amount_minor: Number.isSafeInteger(transaction.amount) ? transaction.amount : null,
      verified_currency: /^[A-Z]{3}$/.test(transaction.currency ?? '') ? transaction.currency : null,
    })
      .eq('provider_reference', reference).eq('provider_domain', configuredDomain).eq('provider_transaction_id', String(transaction.id))
    if (channelError) throw new Error('Could not record payment channel.')
  }
  const result = Array.isArray(data) ? data[0] : data
  return result as { payment_status: string; subscription_status: string } | null
}

function constantTimeEqual(left: Uint8Array, right: Uint8Array) {
  if (left.length !== right.length) return false
  let mismatch = 0
  for (let i = 0; i < left.length; i += 1) mismatch |= left[i] ^ right[i]
  return mismatch === 0
}

function fromHex(hex: string) {
  if (!/^[0-9a-f]{128}$/i.test(hex)) return null
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return bytes
}

async function hmacSha512(secret: string, message: Uint8Array) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-512' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, message))
}

export async function verifyPaystackWebhook(rawBody: Uint8Array, headers: Headers) {
  const currentHeader = headers.get('paystack-signature')
  const signingSecret = Deno.env.get('PAYSTACK_WEBHOOK_SECRET')
  if (currentHeader !== null) {
    if (!signingSecret?.startsWith('whsec_')) return false
    const entries = currentHeader.split(',').map((part) => part.trim())
    const timestamp = entries.find((part) => part.startsWith('t='))?.slice(2)
    const versions = entries.filter((part) => part.startsWith('v1=')).map((part) => part.slice(3))
    const seconds = Number(timestamp)
    if (!/^[0-9]{1,12}$/.test(timestamp ?? '') || !Number.isFinite(seconds)
      || Math.abs(Date.now() / 1000 - seconds) > 300 || versions.length === 0) return false
    const prefix = new TextEncoder().encode(`${timestamp}.`)
    const signed = new Uint8Array(prefix.length + rawBody.length)
    signed.set(prefix)
    signed.set(rawBody, prefix.length)
    const expected = await hmacSha512(signingSecret, signed)
    return versions.some((version) => {
      const separator = version.indexOf(':')
      const supplied = fromHex(separator >= 0 ? version.slice(separator + 1) : '')
      return supplied !== null && constantTimeEqual(expected, supplied)
    })
  }

  const legacyHeader = headers.get('x-paystack-signature')
  const secretKey = getPaystackSecret()
  if (legacyHeader && secretKey) {
    const expected = await hmacSha512(secretKey, rawBody)
    const supplied = fromHex(legacyHeader)
    return supplied !== null && constantTimeEqual(expected, supplied)
  }
  return false
}

export function checkoutEnabled() {
  return Deno.env.get('PAYSTACK_INITIATION_ENABLED') === 'true'
}

export function trustedCheckout(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const target = new URL(value)
  return target.origin === 'https://checkout.paystack.com' && !target.username && !target.password && target.pathname.length > 1
}

// A single bounded reconciliation per new checkout. Never retry initialization here.
export async function syncCustomer(service: SupabaseClient, secret:string, userId:string, email:string) {
  const signal=AbortSignal.timeout(3500)
  const headers={Authorization:'Bearer '+secret,'Content-Type':'application/json'}
  const base='https://api.paystack.co/customer'
  try {
    const request=service.rpc('transport_customer',{p_user:userId})
    const {data,error}=await request.abortSignal(signal)
    if(error || data?.email!==email || !data.first_name || !data.last_name || !/^\+233[235]\d{8}$/.test(data.phone))return false
    const fields={first_name:data.first_name,last_name:data.last_name,phone:data.phone}
    const response=await fetch(base+'/'+encodeURIComponent(email),{headers,signal,redirect:'error'})
    if(response.status===404){
      const created=await fetch(base,{headers,signal,method:'POST',redirect:'error',body:JSON.stringify({...fields,email})})
      return created.ok && (await created.json()).status===true
    }
    if(!response.ok)return false
    const result=await response.json()
    const record=result.data
    if(!result.status || record?.email!==email || record.domain!==getPaystackDomain(secret) || !/^CUS_[a-zA-Z0-9]+$/.test(record.customer_code))return false
    if(record.first_name===fields.first_name && record.last_name===fields.last_name && record.phone===fields.phone)return true
    const updated=await fetch(base+'/'+record.customer_code,{headers,signal,method:'PUT',redirect:'error',body:JSON.stringify(fields)})
    return updated.ok && (await updated.json()).status===true
  }catch{return false}
}

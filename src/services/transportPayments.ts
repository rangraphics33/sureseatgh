import { assertDevelopmentProjectIsIsolated, getSupabaseClient } from './supabaseClient.ts'
import { toUserFacingError } from './userFacingErrors.ts'

interface InitializePaymentResponse {
  authorizationUrl?: string
  reference?: string
  status?: string
  error?: string
}

interface VerifyPaymentResponse {
  status: 'not_started' | 'initializing' | 'checkout_ready' | 'succeeded' | 'failed' | 'succeeded_unapplied' | 'review_required' | 'pending'
  bookingId?:string
  bookingStatus: string
  error?: string
}

function throwFunctionError(error: { message: string } | null, operation: string) {
  if (error) throw toUserFacingError(error, 'We’re still checking your payment. Check its status before paying again.', operation)
}

export async function requireCheckout() {
  assertDevelopmentProjectIsIsolated('payment checkout')
  const { data, error } = await getSupabaseClient().functions.invoke<{ready:boolean; initiationEnabled:boolean}>(
    'verify-transport-payment', {body:{preflight:true}},
  )
  if (error || !data?.ready || !data.initiationEnabled)
    throw new Error('Checkout is paused. You can still check existing payments.')
}

export function openPaystack(url: string) {
  const target = new URL(url)
  if (target.origin !== 'https://checkout.paystack.com' || target.username || target.password || target.pathname.length < 2)
    throw new Error('Invalid checkout address. Check payment history before paying.')
  window.location.assign(target.href)
}

export const transportPaymentService = {
  async initialize(bookingId: string) {
    assertDevelopmentProjectIsIsolated('trip payments')
    const { data, error } = await getSupabaseClient().functions.invoke<InitializePaymentResponse>(
      'initialize-transport-payment', { body: { bookingId } },
    )
    throwFunctionError(error, 'Could not start Paystack checkout')
    if (data?.error) throw toUserFacingError({ message: data.error }, 'We couldn’t start payment. Please try again.', 'trip-payment-initialize')
    return data
  },

  async verify(input: { bookingId?: string; reference?: string }) {
    assertDevelopmentProjectIsIsolated('trip payment verification')
    const { data, error } = await getSupabaseClient().functions.invoke<VerifyPaymentResponse>(
      'verify-transport-payment', { body: input },
    )
    throwFunctionError(error, 'Could not verify payment')
    if (data?.error) throw toUserFacingError({ message: data.error }, 'We’re still checking your payment. Check its status before paying again.', 'trip-payment-verification')
    if (!data?.status) throw new Error('The payment service returned no verification result.')
    return data
  },
}

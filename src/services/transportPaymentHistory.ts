import { getSupabaseClient } from './supabaseClient.ts'

export interface PassengerPaymentHistoryItem {
  payment_id: string
  payment_type: 'trip' | 'subscription'
  transaction_reference: string
  booking_id: string | null
  booking_reference: string | null
  subscription_id: string | null
  amount_minor: number | string
  currency: string
  payment_status: string
  payment_environment?: string | null
  payment_method?: string | null
  refund_status: string | null
  created_at: string
}

export const transportPaymentHistoryService = {
  async listMine(limit = 50): Promise<PassengerPaymentHistoryItem[]> {
    const { data, error } = await getSupabaseClient().rpc('list_my_transport_payment_history', { p_limit: limit })
    if (error) throw new Error('We couldn’t load your payment history. Please try again.')
    return (data ?? []) as PassengerPaymentHistoryItem[]
  },
  async requestRefund(item: PassengerPaymentHistoryItem, amountMinor: number, reason: string): Promise<string> {
    const { data, error } = await getSupabaseClient().rpc('request_transport_refund', {
      p_payment_attempt_id: item.payment_type === 'trip' ? item.payment_id : null,
      p_subscription_payment_attempt_id: item.payment_type === 'subscription' ? item.payment_id : null,
      p_amount_minor: amountMinor,
      p_reason: reason,
      p_idempotency_key: crypto.randomUUID().replaceAll('-', ''),
    })
    if (error || typeof data !== 'string') throw new Error('We couldn’t submit the refund request. Please check payment eligibility and try again.')
    return data
  },
}

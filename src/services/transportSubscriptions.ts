import { assertDevelopmentProjectIsIsolated, getSupabaseClient } from './supabaseClient.ts'
import type { SubscriptionSnapshot, ActiveSubscription, SubscriptionPayment } from '../features/subscriptions/SubscriptionScreen.tsx'
import { toUserFacingError } from './userFacingErrors.ts'

interface SnapshotRow {
  subscription_id: string; route_id: string; pickup_stop_index: number; dropoff_stop_index: number
  package_period: ActiveSubscription['period']; travel_direction: ActiveSubscription['direction']
  starts_on: string; ends_on: string; service_dates: string[]; weekend_dates: string[]
  total_paid: number | string; journeys_used: number; journeys_allowed: number; used_journey_ids: string[]; status: string
  renewal_id: string | null; renewal_route_id: string | null; renewal_pickup: number | null; renewal_dropoff: number | null
  renewal_period: ActiveSubscription['period'] | null; renewal_direction: ActiveSubscription['direction'] | null
  renewal_starts_on: string | null; renewal_ends_on: string | null; renewal_dates: string[] | null
  renewal_weekend_dates: string[] | null; renewal_paid: number | string | null; renewal_used_journey_ids: string[] | null; renewal_status: string | null
}

function mapSubscription(row: SnapshotRow, prefix = ''): ActiveSubscription | null {
  const id = prefix ? row.renewal_id : row.subscription_id
  if (!id) return null
  return {
    id,
    routeId: (prefix ? row.renewal_route_id : row.route_id)!,
    pickupIndex: (prefix ? row.renewal_pickup : row.pickup_stop_index)!,
    dropoffIndex: (prefix ? row.renewal_dropoff : row.dropoff_stop_index)!,
    period: (prefix ? row.renewal_period : row.package_period)!,
    direction: (prefix ? row.renewal_direction : row.travel_direction)!,
    startDate: (prefix ? row.renewal_starts_on : row.starts_on)!,
    endDate: (prefix ? row.renewal_ends_on : row.ends_on)!,
    serviceDates: (prefix ? row.renewal_dates : row.service_dates) ?? [],
    weekendDates: (prefix ? row.renewal_weekend_dates : row.weekend_dates) ?? [],
    totalPaid: Number(prefix ? row.renewal_paid : row.total_paid),
    completedJourneyIds: (prefix ? row.renewal_used_journey_ids : row.used_journey_ids) ?? [],
    status: (prefix ? row.renewal_status : row.status)!,
  }
}

export const transportSubscriptionService = {
  async createHold(input: { idempotencyKey: string; routeId: string; pickupIndex: number; dropoffIndex: number; period: string; direction: string; startDate: string; weekendDates: string[] }) {
    assertDevelopmentProjectIsIsolated('subscription purchases')
    const { data, error } = await getSupabaseClient().rpc('create_transport_subscription_hold', {
      p_idempotency_key: input.idempotencyKey, p_route_id: input.routeId,
      p_pickup_stop_index: input.pickupIndex, p_dropoff_stop_index: input.dropoffIndex,
      p_period: input.period, p_direction: input.direction, p_start_date: input.startDate,
      p_weekend_dates: input.weekendDates,
    })
    if (error) throw toUserFacingError(error, 'Subscription checkout could not be started. Please try again.', 'subscription-hold')
    const row = Array.isArray(data) ? data[0] : data
    if (!row?.subscription_id) throw new Error('The server returned no subscription purchase.')
    return row as { subscription_id: string; total_fare: number; hold_expires_at: string }
  },
  async initialize(subscriptionId: string) {
    assertDevelopmentProjectIsIsolated('subscription payments')
    const { data, error } = await getSupabaseClient().functions.invoke<{ authorizationUrl?: string; status?: string; error?: string }>('initialize-transport-subscription-payment', { body: { subscriptionId } })
    if (error) throw toUserFacingError(error, 'We couldn’t start subscription payment. Please try again.', 'subscription-payment')
    if (data?.error) throw toUserFacingError({ message: data.error }, 'We couldn’t start subscription payment. Please try again.', 'subscription-payment-initialize')
    return data
  },
  async verify(reference: string) {
    assertDevelopmentProjectIsIsolated('subscription payment verification')
    const { data, error } = await getSupabaseClient().functions.invoke<{ status?: string; subscriptionStatus?: string; error?: string }>('verify-transport-subscription-payment', { body: { reference } })
    if (error) throw toUserFacingError(error, 'We’re still checking your payment. Check the status before paying again.', 'subscription-payment-verification')
    if (data?.error) throw toUserFacingError({ message: data.error }, 'We’re still checking your payment. Check the status before paying again.', 'subscription-payment-verification')
    return data
  },
  async loadSnapshot(): Promise<SubscriptionSnapshot> {
    const client = getSupabaseClient()
    const [{ data: snapshotData, error: snapshotError }, { data: paymentData, error: paymentError }] = await Promise.all([
      client.rpc('list_my_transport_subscription_snapshot'), client.rpc('list_my_transport_subscription_payments'),
    ])
    if (snapshotError) throw toUserFacingError(snapshotError, 'Your subscription details could not be loaded. Please try again.', 'subscription-snapshot')
    if (paymentError) throw toUserFacingError(paymentError, 'Your subscription payment history could not be loaded. Please try again.', 'subscription-payment-history')
    const row = (Array.isArray(snapshotData) ? snapshotData[0] : snapshotData) as SnapshotRow | null
    const payments = ((paymentData ?? []) as { payment_id: string; created_at: string; amount: number; status: string; provider_reference: string }[])
      .map((p): SubscriptionPayment => ({ id: p.payment_id, date: p.created_at, description: `Subscription payment · ${p.provider_reference}`, amount: Number(p.amount), status: p.status === 'succeeded' ? 'succeeded' : p.status === 'failed' ? 'failed' : 'pending' }))
    return { subscription: row ? mapSubscription(row) : null, renewal: row ? mapSubscription(row, 'renewal_') : null, payments }
  },
}

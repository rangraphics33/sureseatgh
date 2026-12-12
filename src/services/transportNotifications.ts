import { getSupabaseClient } from './supabaseClient.ts'
import { toUserFacingError } from './userFacingErrors.ts'

export interface TransportNotification {
  id: string
  bookingId: string | null
  departureId: string | null
  eventType: string
  title: string
  message: string
  createdAt: string
  readAt: string | null
}

interface NotificationRow {
  notification_id: string
  booking_id: string | null
  departure_id: string | null
  event_type: string
  title: string
  message: string
  created_at: string
  read_at: string | null
}

interface RealtimeNotificationRow extends Omit<NotificationRow, 'notification_id'> {
  id: string
}

function throwOnError(error: { message: string } | null, operation: string) {
  if (error) throw toUserFacingError(error, 'Notifications could not be updated. Please try again.', operation)
}

export const transportNotificationService = {
  subscribeToMine(recipientUserId: string, onInsert: (notification: TransportNotification) => void) {
    const client = getSupabaseClient()
    const channel = client
      .channel(`transport-notifications-${recipientUserId}`)
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'transport_notifications',
        filter: `recipient_user_id=eq.${recipientUserId}`,
      }, (payload) => {
        const row = payload.new as RealtimeNotificationRow
        onInsert({
          id: row.id,
          bookingId: row.booking_id,
          departureId: row.departure_id,
          eventType: row.event_type,
          title: row.title,
          message: row.message,
          createdAt: row.created_at,
          readAt: row.read_at,
        })
      })
      .subscribe()
    return () => { void client.removeChannel(channel) }
  },

  async listMine(limit = 50): Promise<TransportNotification[]> {
    const { data, error } = await getSupabaseClient().rpc('list_my_transport_notifications', {
      p_limit: limit,
    })
    throwOnError(error, 'Could not load notifications')
    return ((data ?? []) as NotificationRow[]).map((row) => ({
      id: row.notification_id,
      bookingId: row.booking_id,
      departureId: row.departure_id,
      eventType: row.event_type,
      title: row.title,
      message: row.message,
      createdAt: row.created_at,
      readAt: row.read_at,
    }))
  },

  async markAllRead(): Promise<void> {
    const { error } = await getSupabaseClient().rpc('mark_my_transport_notifications_read')
    throwOnError(error, 'Could not mark notifications as read')
  },
}

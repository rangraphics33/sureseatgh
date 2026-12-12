import { getSupabaseClient } from './supabaseClient.ts'
import { toUserFacingError } from './userFacingErrors.ts'

export type SupportTopic = 'Booking a ride' | 'My trip' | 'Payments' | 'Account verification' | 'Other'

export interface SupportRequestSummary {
  id: string
  topic: SupportTopic
  status: 'open' | 'in_progress' | 'resolved' | 'closed'
  createdAt: string
}

export interface SupportRequestForStaff extends SupportRequestSummary {
  userId: string
  message: string
  replyEmail: string | null
}

export interface SupportRequestMessage {
  id: string
  authorUserId: string
  message: string
  createdAt: string
}

interface SupportRequestRow {
  id: string
  topic: SupportTopic
  status: SupportRequestSummary['status']
  created_at: string
}

interface StaffSupportRequestRow extends SupportRequestRow {
  user_id: string
  message: string
  reply_email: string | null
}

interface SupportMessageRow {
  id: string
  author_user_id: string
  message: string
  created_at: string
}

function throwOnError(error: { message: string } | null, operation: string) {
  if (error) throw toUserFacingError(error, 'Your support request could not be completed. Please try again.', operation)
}

export const supportRequestService = {
  async listMine(userId: string): Promise<SupportRequestSummary[]> {
    const { data, error } = await getSupabaseClient().from('support_requests')
      .select('id,topic,status,created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(20)
    throwOnError(error, 'Could not load your support requests')
    return ((data ?? []) as SupportRequestRow[]).map((row) => ({
      id: row.id,
      topic: row.topic,
      status: row.status,
      createdAt: row.created_at,
    }))
  },

  async create(input: { userId: string; topic: SupportTopic; message: string; replyEmail: string }) {
    const message = input.message.trim()
    const replyEmail = input.replyEmail.trim().toLowerCase()
    if (message.length < 10 || message.length > 5000) throw new Error('Message must be between 10 and 5,000 characters.')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyEmail)) throw new Error('Enter a valid email address for the reply.')
    const { data, error } = await getSupabaseClient().from('support_requests')
      .insert({ user_id: input.userId, topic: input.topic, message, reply_email: replyEmail })
      .select('id')
      .single()
    throwOnError(error, 'Could not send your support request')
    if (!data?.id) throw new Error('The support request was saved without a reference number.')
    return `SUP-${String(data.id).slice(0, 8).toUpperCase()}`
  },

  async listForStaff(): Promise<SupportRequestForStaff[]> {
    const { data, error } = await getSupabaseClient().from('support_requests')
      .select('id,user_id,topic,message,reply_email,status,created_at')
      .order('created_at', { ascending: false })
      .limit(100)
    throwOnError(error, 'Could not load support requests')
    return ((data ?? []) as StaffSupportRequestRow[]).map((row) => ({
      id: row.id,
      userId: row.user_id,
      topic: row.topic,
      message: row.message,
      replyEmail: row.reply_email,
      status: row.status,
      createdAt: row.created_at,
    }))
  },

  async listMessages(requestId: string): Promise<SupportRequestMessage[]> {
    const { data, error } = await getSupabaseClient().from('support_request_messages')
      .select('id,author_user_id,message,created_at')
      .eq('request_id', requestId)
      .order('created_at', { ascending: true })
    throwOnError(error, 'Could not load support replies')
    return ((data ?? []) as SupportMessageRow[]).map((row) => ({
      id: row.id,
      authorUserId: row.author_user_id,
      message: row.message,
      createdAt: row.created_at,
    }))
  },

  async reply(requestId: string, message: string) {
    const body = message.trim()
    if (!body || body.length > 5000) throw new Error('Reply must contain between 1 and 5,000 characters.')
    const { data, error } = await getSupabaseClient().rpc('reply_to_support_request', {
      p_request_id: requestId,
      p_message: body,
    })
    throwOnError(error, 'Could not send support reply')
    return data as string
  },

  async changeStatus(requestId: string, status: SupportRequestSummary['status']) {
    const { error } = await getSupabaseClient().rpc('update_support_request', {
      p_request_id: requestId,
      p_status: status,
    })
    throwOnError(error, 'Could not update support request status')
  },
}

import { getSupabaseClient } from './supabaseClient.ts'

export interface AuditLogEntry {
  id: string
  actor_id: string | null
  subject_user_id: string | null
  action: string
  details: Record<string, unknown> | null
  created_at: string
}

export const auditLogService = {
  async list(input: { from?: string; to?: string; action?: string; actor?: string; page: number; pageSize: number }) {
    let query = getSupabaseClient().from('audit_logs')
      .select('id, actor_id, subject_user_id, action, details, created_at', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range((input.page - 1) * input.pageSize, input.page * input.pageSize - 1)
    if (input.from) query = query.gte('created_at', `${input.from}T00:00:00.000Z`)
    if (input.to) query = query.lt('created_at', `${input.to}T23:59:59.999Z`)
    if (input.action) query = query.ilike('action', `%${input.action}%`)
    if (input.actor) query = query.eq('actor_id', input.actor)
    const { data, count, error } = await query
    if (error) throw new Error('We couldn’t load the audit log. Check your access and try again.')
    return { items: (data ?? []) as AuditLogEntry[], total: count ?? 0 }
  },
}

import { createClient } from 'jsr:@supabase/supabase-js@2'
import { getServiceClient } from '../_shared/paystack.ts'

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character] ?? character)
}

Deno.serve(async (request) => {
  const origin = request.headers.get('Origin') ?? ''
  const appUrl = Deno.env.get('APP_BASE_URL') ?? ''
  let allowedOrigin = ''
  try { allowedOrigin = new URL(appUrl).origin } catch { /* Configured below as unavailable. */ }
  const corsHeaders = {
    'Access-Control-Allow-Origin': origin === allowedOrigin ? origin : allowedOrigin,
    'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  }
  const respond = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return respond(405, { error: 'Method not allowed.' })

  try {
    const token = request.headers.get('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]
    const url = Deno.env.get('SUPABASE_URL')
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
    const resendKey = Deno.env.get('RESEND_API_KEY')
    const sender = Deno.env.get('RESEND_FROM_EMAIL')
    if (!token || !url || !anonKey) return respond(401, { error: 'Sign in to send a Driver decision.' })
    if (!resendKey || !sender) return respond(503, { error: 'Driver decision email is not configured. Set RESEND_API_KEY and RESEND_FROM_EMAIL.' })

    const userClient = createClient(url, anonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data: actor, error: actorError } = await userClient.auth.getUser(token)
    if (actorError || !actor.user) return respond(401, { error: 'Your session has expired. Sign in again.' })
    const { data: canReview, error: permissionError } = await userClient.rpc('current_user_has_permission', { p_permission_code: 'drivers.approve' })
    if (permissionError || canReview !== true) return respond(403, { error: 'You do not have permission to send Driver decision emails.' })

    const body = await request.json().catch(() => null) as { applicationId?: unknown } | null
    if (typeof body?.applicationId !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.applicationId)) {
      return respond(400, { error: 'A valid Driver application is required.' })
    }
    const service = getServiceClient()
    const { data: application, error: applicationError } = await service.from('driver_applications')
      .select('id,user_id,status,rejection_reason')
      .eq('id', body.applicationId)
      .maybeSingle()
    if (applicationError) throw new Error('Could not load the reviewed application.')
    if (!application || !['approved', 'rejected'].includes(application.status)) {
      return respond(409, { error: 'This application does not have a completed decision.' })
    }
    const { data: applicant, error: applicantError } = await service.auth.admin.getUserById(application.user_id)
    if (applicantError || !applicant.user?.email) throw new Error('The applicant email address is unavailable.')

    const approved = application.status === 'approved'
    const reason = typeof application.rejection_reason === 'string' ? application.rejection_reason : ''
    const displayName = applicant.user.user_metadata?.full_name || 'Driver applicant'
    const subject = approved ? 'Your SureSeat Driver application is approved' : 'An update on your SureSeat Driver application'
    const message = approved
      ? 'Your Driver application has been approved. Sign in to access your Driver dashboard, assigned departures, and Boarding Gate.'
      : `Your Driver application was not approved. Reason: ${reason}. Sign in to review your application and contact support about next steps.`
    const html = `<p>Hello ${escapeHtml(String(displayName))},</p><p>${escapeHtml(message)}</p><p>SureSeat Ghana</p>`
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `driver-application-review-${application.id}-${application.status}`,
      },
      body: JSON.stringify({ from: sender, to: [applicant.user.email], subject, html, text: `Hello ${displayName},\n\n${message}\n\nSureSeat Ghana` }),
      signal: AbortSignal.timeout(12_000),
    })
    const result = await response.json().catch(() => null) as { id?: string; message?: string } | null
    if (!response.ok || !result?.id) return respond(502, { error: result?.message || 'Resend could not confirm email delivery.' })
    return new Response(JSON.stringify({ sent: true }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
  } catch (error) {
    console.error('send-driver-application-review-email failed', error instanceof Error ? error.message : 'unknown error')
    return respond(503, { error: 'Driver decision email could not be sent.' })
  }
})

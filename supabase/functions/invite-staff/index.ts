import { createClient } from 'jsr:@supabase/supabase-js@2'

function jsonResponse(status: number, body: Record<string, unknown>, origin: string) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Content-Type': 'application/json',
      Vary: 'Origin',
    },
  })
}

function getAppUrl() {
  const value = Deno.env.get('APP_BASE_URL')
  if (!value) throw new Error('Invitation email is not configured.')

  const url = new URL(value)
  const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !localHttp) || url.username || url.password
    || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new Error('Invitation email is not configured.')
  }
  return url
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]!)
}

Deno.serve(async (request) => {
  let appUrl: URL
  try {
    appUrl = getAppUrl()
  } catch {
    return new Response(JSON.stringify({ error: 'Invitation email is not configured.' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const requestOrigin = request.headers.get('Origin')
  if (requestOrigin && requestOrigin !== appUrl.origin) {
    return new Response(JSON.stringify({ error: 'Origin is not allowed.' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    })
  }
  const origin = requestOrigin ?? appUrl.origin

  if (request.method === 'OPTIONS') return new Response('ok', {
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      Vary: 'Origin',
    },
  })
  if (request.method !== 'POST') return jsonResponse(405, { error: 'Method not allowed.' }, origin)

  const authorization = request.headers.get('Authorization')
  const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1]
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
  const resendKey = Deno.env.get('RESEND_API_KEY')
  const from = Deno.env.get('RESEND_FROM_EMAIL')?.trim()
  if (!token || !supabaseUrl || !anonKey) {
    return jsonResponse(401, { error: 'Sign in to invite staff.' }, origin)
  }
  if (!resendKey || !from || !from.includes('@') || /[\r\n]/.test(from)) {
    return jsonResponse(503, { error: 'Invitation email is not configured.' }, origin)
  }

  try {
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data: userResult, error: userError } = await userClient.auth.getUser(token)
    if (userError || !userResult.user) {
      return jsonResponse(401, { error: 'Your session has expired. Sign in again.' }, origin)
    }

    const body = await request.json().catch(() => null) as {
      email?: unknown
      permissions?: unknown
    } | null
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
    const permissions = body?.permissions
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      || !Array.isArray(permissions) || permissions.length > 32
      || permissions.some((permission) => typeof permission !== 'string')
      || new Set(permissions).size !== permissions.length) {
      return jsonResponse(400, { error: 'Enter a valid email address and permission selection.' }, origin)
    }

    const { data: invitationToken, error: invitationError } = await userClient.rpc('issue_admin_invitation', {
      p_email: email,
      p_role: 'staff',
      p_staff_permissions: permissions,
    })
    if (invitationError || typeof invitationToken !== 'string' || !/^[0-9a-f]{64}$/i.test(invitationToken)) {
      console.error('Staff invitation could not be issued', invitationError?.code ?? 'invalid_result')
      return jsonResponse(403, { error: 'Staff invitation could not be created. Verify your access and invitation details.' }, origin)
    }

    const invitationUrl = new URL('/accept-invitation', appUrl)
    invitationUrl.searchParams.set('token', invitationToken)
    const delivery = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [email],
        subject: 'You are invited to SureSeat',
        text: `You have been invited to join SureSeat staff. Sign in with this email address, then accept the invitation: ${invitationUrl.toString()}`,
        html: `<p>You have been invited to join SureSeat staff.</p><p>Sign in with <strong>${escapeHtml(email)}</strong>, then <a href="${escapeHtml(invitationUrl.toString())}">accept the invitation</a>.</p>`,
      }),
      signal: AbortSignal.timeout(12_000),
    })
    const deliveryResult = await delivery.json().catch(() => null) as { id?: unknown } | null
    if (!delivery.ok || typeof deliveryResult?.id !== 'string' || !deliveryResult.id) {
      console.error('Resend could not confirm staff invitation delivery', delivery.status)
      return jsonResponse(502, {
        error: 'The invitation was created, but email delivery could not be confirmed. Create a new invitation to retry; it will replace the previous link.',
      }, origin)
    }

    return jsonResponse(200, { status: 'sent' }, origin)
  } catch {
    console.error('Staff invitation delivery failed')
    return jsonResponse(503, { error: 'Invitation email could not be sent. Please retry or contact support.' }, origin)
  }
})

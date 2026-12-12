import { getSupabaseClient } from './supabaseClient.ts'
import { toUserFacingError } from './userFacingErrors.ts'

export type DashboardMetricStatus = 'live' | 'not_connected' | 'access_denied' | 'error'

export interface DashboardMetric {
  label: string
  value: number | null
  status: DashboardMetricStatus
  detail: string
}

export interface DashboardActivity {
  id: string
  action: string
  created_at: string
  subject_user_id: string | null
}

export interface AdminDashboardData {
  metrics: DashboardMetric[]
  activity: DashboardActivity[]
  activityStatus: DashboardMetricStatus
  activityDetail: string
}

export interface AdminDashboardAccess {
  roles: readonly string[]
  permissions: readonly string[]
}

function isAdministrator(access: AdminDashboardAccess) {
  return access.roles.includes('super_admin')
}

function canRead(access: AdminDashboardAccess, permission: string) {
  return isAdministrator(access) || access.permissions.includes(permission)
}

function classifyQueryError(error: { code?: string; message: string }): Pick<DashboardMetric, 'status' | 'detail'> {
  if (error.code === '42P01' || error.code === 'PGRST205') {
    return { status: 'not_connected', detail: 'The required database table is not connected.' }
  }
  if (error.code === '42501' || /row-level security|permission denied/i.test(error.message)) {
    return { status: 'access_denied', detail: 'Your account does not have permission to view this data.' }
  }
  return { status: 'error', detail: toUserFacingError(error, 'This report is temporarily unavailable. Please try again.', 'admin-dashboard').message }
}

async function countRows(
  label: string,
  table: 'profiles' | 'driver_applications' | 'vehicles' | 'identity_verifications' | 'transport_bookings' | 'transport_departures',
  access: AdminDashboardAccess,
  permission: string,
  status?: string | string[],
): Promise<DashboardMetric> {
  if (!canRead(access, permission)) {
    return {
      label,
      value: null,
      status: 'access_denied',
      detail: `Requires the ${permission} permission.`,
    }
  }

  let query = getSupabaseClient().from(table).select('id', { count: 'exact', head: true })
  if (typeof status === 'string') query = query.eq('status', status)
  else if (status) query = query.in('status', status)
  const { count, error } = await query
  if (error) return { label, value: null, ...classifyQueryError(error) }
  if (count === null) {
    return { label, value: null, status: 'error', detail: 'Supabase did not return a record count.' }
  }
  return { label, value: count, status: 'live', detail: 'Live count from Supabase.' }
}

export async function loadAdminDashboard(access: AdminDashboardAccess): Promise<AdminDashboardData> {
  const [accounts, approvedDrivers, vehicles, bookings, activeTrips, pendingApplications, pendingIdentity, payments, subscriptions] =
    await Promise.all([
      countRows('Accounts', 'profiles', access, 'passengers.read'),
      countRows('Approved driver applications', 'driver_applications', access, 'drivers.approve', 'approved'),
      countRows('Registered vehicles', 'vehicles', access, 'vehicles.manage'),
      countRows('Bookings', 'transport_bookings', access, 'bookings.read'),
      countRows('Active trips', 'transport_departures', access, 'bookings.read', ['boarding', 'in_progress']),
      countRows('Pending driver applications', 'driver_applications', access, 'drivers.approve', 'pending'),
      countRows('Pending identity reviews', 'identity_verifications', access, 'verification.review', 'pending'),
      countVerifiedTransportPayments(access),
      countTransportSubscriptions(access),
    ])
  const mayReadAudit = canRead(access, 'audit.read')
  if (!mayReadAudit) {
    return {
      metrics: [accounts, approvedDrivers, vehicles, bookings, activeTrips, pendingApplications, pendingIdentity, payments, subscriptions],
      activity: [],
      activityStatus: 'access_denied',
      activityDetail: 'Recent activity requires the audit.read permission.',
    }
  }

  const { data, error } = await getSupabaseClient()
    .from('audit_logs')
    .select('id, action, created_at, subject_user_id')
    .order('created_at', { ascending: false })
    .limit(8)

  if (error) {
    const classified = classifyQueryError(error)
    return {
      metrics: [accounts, approvedDrivers, vehicles, bookings, activeTrips, pendingApplications, pendingIdentity, payments, subscriptions],
      activity: [],
      activityStatus: classified.status,
      activityDetail: classified.detail,
    }
  }

  return {
    metrics: [accounts, approvedDrivers, vehicles, bookings, activeTrips, pendingApplications, pendingIdentity, payments, subscriptions],
    activity: data ?? [],
    activityStatus: 'live',
    activityDetail: 'Authorized recent audit activity.',
  }
}

async function countTransportSubscriptions(access: AdminDashboardAccess): Promise<DashboardMetric> {
  const label = 'Subscriptions'
  if (!canRead(access, 'subscriptions.read')) {
    return { label, value: null, status: 'access_denied', detail: 'Requires the subscriptions.read permission.' }
  }
  const { data, error } = await getSupabaseClient().rpc('admin_transport_subscription_dashboard_summary')
  if (error) return { label, value: null, ...classifyQueryError(error) }
  const row = Array.isArray(data) ? data[0] : data
  if (!row || typeof row.active_or_scheduled !== 'number') {
    return { label, value: null, status: 'error', detail: 'Supabase did not return subscription metrics.' }
  }
  return { label, value: row.active_or_scheduled, status: 'live', detail: `${row.pending_payment} packages pending payment; ${row.verified_payment_count} verified subscription payments.` }
}

async function countVerifiedTransportPayments(access: AdminDashboardAccess): Promise<DashboardMetric> {
  const label = 'Transport payments'
  if (!canRead(access, 'subscriptions.read')) {
    return { label, value: null, status: 'access_denied', detail: 'Requires the subscriptions.read permission.' }
  }
  const { data, error } = await getSupabaseClient().rpc('admin_transport_payment_dashboard_summary')
  if (error) return { label, value: null, ...classifyQueryError(error) }
  const summary = Array.isArray(data) ? data[0] : null
  if (!summary) return { label, value: null, status: 'error', detail: 'Supabase did not return a payment summary.' }
  return {
    label,
    value: Number(summary.verified_count),
    status: 'live',
    detail: `${summary.total_attempts} attempts · ${summary.pending_count} in progress · ${summary.review_count} need review. Counts only; no payment or passenger details are exposed.`,
  }
}

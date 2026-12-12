import { useCallback, useEffect, useState } from 'react'
import { MailPlus, RefreshCw, UserRound, X } from 'lucide-react'
import { FunctionsHttpError } from '@supabase/supabase-js'
import { getSupabaseClient } from '../../services/supabaseClient.ts'
import { toUserFacingError } from '../../services/userFacingErrors.ts'
import AdminPersonSupportDetails from './AdminPersonSupportDetails.tsx'

type Permission = string
interface Department { id: string; name: string; description: string; active: boolean }
interface PermissionDefinition { permission_code: string; description: string }
interface StaffUser { id: string; name: string | null; email: string; permissions: string[]; departmentIds: string[]; status: 'active' | 'suspended'; jobTitle: string }
interface Invitation { id: string; email: string; requested_permissions: string[]; expires_at: string; created_at: string }

function failure(error: unknown, fallback: string) { return toUserFacingError(error, fallback, 'staff-access').message }

async function invitationFailure(error: unknown) {
  if (error instanceof FunctionsHttpError && error.context instanceof Response) {
    const body = await error.context.clone().json().catch(() => null) as { error?: unknown } | null
    if (typeof body?.error === 'string') return toUserFacingError({ message: body.error }, 'Staff invitation could not be created. Please try again.', 'staff-invitation').message
  }
  return failure(error, 'Staff invitation could not be created.')
}

export default function StaffAccessManagement() {
  const [staff, setStaff] = useState<StaffUser[]>([])
  const [invitations, setInvitations] = useState<Invitation[]>([])
  const [email, setEmail] = useState('')
  const [selectedPermissions, setSelectedPermissions] = useState<Permission[]>([])
  const [departments, setDepartments] = useState<Department[]>([])
  const [permissionCatalog, setPermissionCatalog] = useState<PermissionDefinition[]>([])
  const [departmentPermissions, setDepartmentPermissions] = useState<Record<string, string[]>>({})
  const [departmentName, setDepartmentName] = useState('')
  const [departmentDescription, setDepartmentDescription] = useState('')
  const [editingDepartmentId, setEditingDepartmentId] = useState('')
  const [departmentActive, setDepartmentActive] = useState(true)
  const [selectedDepartmentPermissions, setSelectedDepartmentPermissions] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [reload, setReload] = useState(0)
  const [expandedStaffId, setExpandedStaffId] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const client = getSupabaseClient()
      const [rolesResult, invitesResult, acceptedResult, departmentsResult, permissionResult, departmentPermissionsResult] = await Promise.all([
        client.from('user_roles').select('user_id, created_at').in('role', ['staff', 'department_admin', 'administrator']),
        client.from('admin_invitations').select('id, email, requested_permissions, expires_at, created_at').eq('status', 'pending').eq('invited_role', 'staff').order('created_at', { ascending: false }),
        client.from('admin_invitations').select('accepted_by, email').eq('status', 'accepted').in('invited_role', ['staff', 'department_admin', 'administrator']),
        client.from('departments').select('id, name, description, active').order('name'),
        client.from('staff_permissions').select('permission_code, description').order('permission_code'),
        client.from('department_permissions').select('department_id, permission_code'),
      ])
      if (rolesResult.error) throw rolesResult.error
      if (invitesResult.error) throw invitesResult.error
      if (acceptedResult.error) throw acceptedResult.error
      if (departmentsResult.error) throw departmentsResult.error
      if (permissionResult.error) throw permissionResult.error
      if (departmentPermissionsResult.error) throw departmentPermissionsResult.error
      setDepartments((departmentsResult.data ?? []) as Department[])
      setPermissionCatalog((permissionResult.data ?? []) as PermissionDefinition[])
      const departmentGrantMap: Record<string, string[]> = {}
      for (const row of departmentPermissionsResult.data ?? []) departmentGrantMap[row.department_id] = [...(departmentGrantMap[row.department_id] ?? []), row.permission_code]
      setDepartmentPermissions(departmentGrantMap)
      const ids = [...new Set((rolesResult.data ?? []).map((row) => row.user_id))]
      const emails = new Map((acceptedResult.data ?? []).filter((row) => row.accepted_by).map((row) => [row.accepted_by as string, row.email as string]))
      if (!ids.length) { setStaff([]); setInvitations((invitesResult.data ?? []) as Invitation[]); return }
      const [profilesResult, permissionsResult, accessResult, staffDepartmentsResult] = await Promise.all([
        client.from('profiles').select('id, full_name').in('id', ids),
        client.from('staff_permission_assignments').select('staff_user_id, permission_code').in('staff_user_id', ids),
        client.from('staff_access_profiles').select('user_id, status, job_title').in('user_id', ids),
        client.from('staff_department_assignments').select('staff_user_id, department_id').in('staff_user_id', ids),
      ])
      if (profilesResult.error) throw profilesResult.error
      if (permissionsResult.error) throw permissionsResult.error
      if (accessResult.error) throw accessResult.error
      if (staffDepartmentsResult.error) throw staffDepartmentsResult.error
      const profiles = new Map((profilesResult.data ?? []).map((row) => [row.id, row.full_name]))
      const grants = new Map<string, string[]>()
      for (const row of permissionsResult.data ?? []) grants.set(row.staff_user_id, [...(grants.get(row.staff_user_id) ?? []), row.permission_code])
      const access = new Map((accessResult.data ?? []).map((row) => [row.user_id, row]))
      const staffDepartments = new Map<string, string[]>()
      for (const row of staffDepartmentsResult.data ?? []) staffDepartments.set(row.staff_user_id, [...(staffDepartments.get(row.staff_user_id) ?? []), row.department_id])
      setStaff(ids.map((id) => {
        const profile = access.get(id)
        return { id, name: profiles.get(id) ?? null, email: emails.get(id) ?? '', permissions: grants.get(id) ?? [], departmentIds: staffDepartments.get(id) ?? [], status: profile?.status ?? 'active', jobTitle: profile?.job_title ?? '' }
      }))
      setInvitations((invitesResult.data ?? []) as Invitation[])
    } catch (loadError) {
      setError(failure(loadError, 'Staff access could not be loaded.'))
    } finally { setLoading(false) }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0)
    return () => window.clearTimeout(timer)
  }, [load, reload])

  async function createInvite(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true); setError(''); setMessage('')
    try {
      const { data, error: inviteError } = await getSupabaseClient().functions.invoke('invite-staff', {
        body: { email: email.trim().toLowerCase(), permissions: selectedPermissions },
      })
      if (inviteError) throw inviteError
      if (data?.status !== 'sent') throw new Error('Invitation email delivery could not be confirmed.')
      setEmail(''); setSelectedPermissions([]); setMessage('Invitation email sent. The staff member must sign in with the invited email address to accept.')
      setReload((value) => value + 1)
    } catch (inviteError) { setError(await invitationFailure(inviteError)) }
    finally { setBusy(false) }
  }

  async function changePermission(userId: string, permission: Permission, granted: boolean) {
    setBusy(true); setError(''); setMessage('')
    try {
      const { error: rpcError } = await getSupabaseClient().rpc('set_staff_permission', {
        p_staff_user_id: userId, p_permission_code: permission, p_granted: granted,
      })
      if (rpcError) throw rpcError
      setMessage('Staff access updated and recorded.')
      setReload((value) => value + 1)
    } catch (changeError) { setError(failure(changeError, 'Staff access could not be changed.')) }
    finally { setBusy(false) }
  }

  async function revoke(invitationId: string) {
    setBusy(true); setError('')
    try {
      const { error: rpcError } = await getSupabaseClient().rpc('revoke_admin_invitation', { p_invitation_id: invitationId })
      if (rpcError) throw rpcError
      setMessage('Invitation revoked.')
      setReload((value) => value + 1)
    } catch (revokeError) { setError(failure(revokeError, 'Invitation could not be revoked.')) }
    finally { setBusy(false) }
  }

  async function saveDepartment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(''); setMessage('')
    try {
      const { error: saveError } = await getSupabaseClient().rpc('set_admin_department', {
        p_department_id: editingDepartmentId || null,
        p_name: departmentName,
        p_description: departmentDescription,
        p_active: departmentActive,
        p_permission_codes: selectedDepartmentPermissions,
      })
      if (saveError) throw saveError
      setDepartmentName(''); setDepartmentDescription(''); setEditingDepartmentId(''); setSelectedDepartmentPermissions([]); setDepartmentActive(true)
      setMessage('Department and its permissions were saved and recorded.')
      setReload((value) => value + 1)
    } catch (saveError) { setError(failure(saveError, 'Department could not be saved.')) }
    finally { setBusy(false) }
  }

  function editDepartment(department: Department) {
    setEditingDepartmentId(department.id); setDepartmentName(department.name); setDepartmentDescription(department.description)
    setDepartmentActive(department.active)
    setSelectedDepartmentPermissions(departmentPermissions[department.id] ?? [])
  }

  async function setStaffDepartment(userId: string, departmentId: string, assigned: boolean) {
    setBusy(true); setError(''); setMessage('')
    try {
      const { error: assignError } = await getSupabaseClient().rpc('set_staff_department_assignment', {
        p_staff_user_id: userId, p_department_id: departmentId, p_assigned: assigned,
      })
      if (assignError) throw assignError
      setMessage('Department assignment updated and recorded.')
      setReload((value) => value + 1)
    } catch (assignError) { setError(failure(assignError, 'Department assignment could not be updated.')) }
    finally { setBusy(false) }
  }

  async function setStaffStatus(person: StaffUser, status: 'active' | 'suspended') {
    setBusy(true); setError(''); setMessage('')
    try {
      const { error: statusError } = await getSupabaseClient().rpc('set_staff_access_status', {
        p_user_id: person.id, p_status: status, p_job_title: person.jobTitle,
      })
      if (statusError) throw statusError
      setMessage(`Staff access ${status === 'active' ? 'reactivated' : 'suspended'} and recorded.`)
      setReload((value) => value + 1)
    } catch (statusError) { setError(failure(statusError, 'Staff status could not be updated.')) }
    finally { setBusy(false) }
  }

  function updateJobTitle(userId: string, jobTitle: string) {
    setStaff((current) => current.map((person) => person.id === userId ? { ...person, jobTitle } : person))
  }

  async function revokeStaff(userId: string) {
    setBusy(true); setError(''); setMessage('')
    try {
      const { error: revokeError } = await getSupabaseClient().rpc('revoke_staff_access', { p_user_id: userId })
      if (revokeError) throw revokeError
      setMessage('Staff access revoked and recorded.')
      setReload((value) => value + 1)
    } catch (revokeError) { setError(failure(revokeError, 'Staff access could not be revoked.')) }
    finally { setBusy(false) }
  }

  return <>
    <div className="page-title"><div><p className="eyebrow">ADMIN · ACCESS CONTROL</p><h1>Staff & departments</h1><p className="muted">Invite staff and grant only the permissions needed for their work.</p></div><button className="button button-secondary" onClick={() => setReload((value) => value + 1)} disabled={loading}><RefreshCw />Refresh</button></div>
    {error && <p className="auth-feedback auth-error" role="alert">{error}</p>}{message && <p className="auth-feedback auth-success" role="status">{message}</p>}
    <section className="panel staff-invite-panel"><div className="section-heading"><div><h2>Invite staff member</h2><p className="muted">They can use an existing SureSeat account or create one before accepting.</p></div><MailPlus /></div><form className="staff-invite-form" onSubmit={(event) => void createInvite(event)}><label className="field">Work email<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@company.com" required /></label><fieldset className="department-options"><legend>Assign permissions</legend>{permissionCatalog.length ? permissionCatalog.map(({ permission_code, description }) => <label className="department-choice" key={permission_code}><input type="checkbox" checked={selectedPermissions.includes(permission_code)} onChange={(event) => setSelectedPermissions((current) => event.target.checked ? [...new Set([...current, permission_code])] : current.filter((permission) => permission !== permission_code))} /><span><strong>{permission_code}</strong><small>{description}</small></span></label>) : <p className="muted">No permission definitions are available.</p>}</fieldset><button className="button button-primary" disabled={busy || !permissionCatalog.length}>{busy ? 'Creating invitation…' : 'Create staff invitation'} <MailPlus /></button></form></section>
    <section className="panel staff-list-panel"><div className="section-heading"><div><h2>Departments</h2><p className="muted">Database-backed departments and permission groups.</p></div><span className="status-pill">{departments.filter((item) => item.active).length} active</span></div>{departments.length ? departments.map((department) => <article className="pending-invite-row" key={department.id}><div><strong>{department.name} · {department.active ? 'Active' : 'Inactive'}</strong><small>{department.description || 'No description'} · {(departmentPermissions[department.id] ?? []).join(' · ') || 'No permissions assigned'}</small></div><button className="button button-secondary" type="button" disabled={busy} onClick={() => editDepartment(department)}>Edit</button></article>) : <p className="muted">No departments are configured.</p>}
      <form className="staff-invite-form" onSubmit={(event) => void saveDepartment(event)}><h3>{editingDepartmentId ? 'Edit department' : 'Create department'}</h3><label className="field">Department name<input required minLength={2} maxLength={80} value={departmentName} onChange={(event) => setDepartmentName(event.target.value)} /></label><label className="field">Description<textarea maxLength={500} value={departmentDescription} onChange={(event) => setDepartmentDescription(event.target.value)} /></label>{editingDepartmentId && <label className="department-choice"><input type="checkbox" checked={departmentActive} onChange={(event) => setDepartmentActive(event.target.checked)} /><span><strong>Department active</strong><small>Inactive departments stop granting their permissions.</small></span></label>}<fieldset className="department-options"><legend>Department permissions</legend>{permissionCatalog.map(({ permission_code, description }) => <label className="department-choice" key={permission_code}><input type="checkbox" checked={selectedDepartmentPermissions.includes(permission_code)} onChange={(event) => setSelectedDepartmentPermissions((current) => event.target.checked ? [...new Set([...current, permission_code])] : current.filter((permission) => permission !== permission_code))} /><span><strong>{permission_code}</strong><small>{description}</small></span></label>)}</fieldset><div className="button-row"><button className="button button-primary" disabled={busy}>{busy ? 'Saving…' : editingDepartmentId ? 'Save department' : 'Create department'}</button>{editingDepartmentId && <button className="button button-secondary" type="button" onClick={() => { setEditingDepartmentId(''); setDepartmentName(''); setDepartmentDescription(''); setSelectedDepartmentPermissions([]); setDepartmentActive(true) }}>Cancel</button>}</div></form>
    </section>
    <section className="panel staff-list-panel"><div className="section-heading"><div><h2>Staff accounts</h2><p className="muted">Manage job titles, department assignment and individual permissions.</p></div><span className="status-pill">{staff.length} accounts</span></div>
      {loading ? <p className="muted" role="status">Loading staff access…</p> : staff.length === 0 ? <p className="muted">No staff accounts have accepted an invitation.</p> : staff.map((person) => <article className="staff-user-card" key={person.id}><div className="people-card-heading"><span className="avatar"><UserRound /></span><div><strong>{person.name || 'Staff account'}</strong><small>{person.email || person.id} · {person.status}</small></div></div>
        <div className="form-grid"><label className="field">Job title<input maxLength={100} value={person.jobTitle} onChange={(event) => updateJobTitle(person.id, event.target.value)} /></label><button type="button" className="button button-secondary" disabled={busy} onClick={() => void setStaffStatus(person, person.status === 'active' ? 'suspended' : 'active')}>{person.status === 'active' ? 'Suspend access' : 'Reactivate access'}</button></div>
        <fieldset className="department-options"><legend>Departments</legend>{departments.filter((department) => department.active).map((department) => <label className="department-choice" key={department.id}><input type="checkbox" checked={person.departmentIds.includes(department.id)} disabled={busy} onChange={(event) => void setStaffDepartment(person.id, department.id, event.target.checked)} /><span><strong>{department.name}</strong><small>{(departmentPermissions[department.id] ?? []).join(' · ') || 'No inherited permissions'}</small></span></label>)}</fieldset>
        <fieldset className="department-options"><legend>Individual permissions</legend>{permissionCatalog.map(({ permission_code, description }) => <label className="department-choice" key={permission_code}><input type="checkbox" checked={person.permissions.includes(permission_code)} disabled={busy || person.status === 'suspended'} onChange={(event) => void changePermission(person.id, permission_code, event.target.checked)} /><span><strong>{permission_code}</strong><small>{description}</small></span></label>)}</fieldset>
        <div className="button-row"><button type="button" className="button button-secondary" onClick={() => setExpandedStaffId((current) => current === person.id ? '' : person.id)} aria-expanded={expandedStaffId === person.id}>{expandedStaffId === person.id ? 'Hide details' : 'Staff details & password help'}</button><button type="button" className="button button-danger" disabled={busy} onClick={() => void revokeStaff(person.id)}>Revoke staff access</button></div>{expandedStaffId === person.id && <AdminPersonSupportDetails userId={person.id} role="staff" canEdit canResetPassword canReadIdentityDocuments={false} canReadDriverDocuments={false} />}</article>)}
    </section>
    <section className="panel staff-list-panel"><div className="section-heading"><div><h2>Pending invitations</h2><p className="muted">An invitation is accepted after the person signs in with the matching email.</p></div><span className="status-pill">{invitations.length} pending</span></div>{invitations.length === 0 ? <p className="muted">No pending invitations.</p> : invitations.map((invitation) => <article className="pending-invite-row" key={invitation.id}><div><strong>{invitation.email}</strong><small>{invitation.requested_permissions.join(' · ') || 'No departments assigned'} · Expires {new Date(invitation.expires_at).toLocaleDateString()}</small></div><button className="button button-danger" disabled={busy} onClick={() => void revoke(invitation.id)}><X />Revoke</button></article>)}</section>
  </>
}

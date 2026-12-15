import { CorporateServices,ManagerLink,WorkPortal } from '../../WorkPortal.tsx'
import {Enrollment} from './Enrollment.tsx'
import {ghPhone,splitName} from '../../services/contact.ts'
import { lazy, Suspense, useEffect, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { ArrowRight, ShieldCheck } from 'lucide-react'
import App from '../../App.tsx'
import type { DriverDocumentType } from '../../services/auth.ts'
import DriverRouteSelector from '../driver/DriverRouteSelector.tsx'
import {
  canAccessWorkspacePath,
  canSignInToPortal,
  getPortalForWorkspacePath,
  getSafeReturnPath,
  getWorkspaceOptions,
  isAccountRestricted,
  resolveAuthRoute,
} from './access.ts'
import type { AuthPortal } from './access.ts'
import AuthScreen from './AuthScreen.tsx'
import type { AuthScreenKind } from './AuthScreen.tsx'
import { useAuth } from './authContext.ts'
import { getSupabaseClient } from '../../services/supabaseClient.ts'
import DriverApplicationStatus from '../driver/DriverApplicationStatus.tsx'
import { toUserFacingError } from '../../services/userFacingErrors.ts'

const DriverRoutePreferences = lazy(() => import('../driver/DriverRoutePreferences.tsx'))

const requiredDriverDocuments = [
  { key: 'ghana_card', label: 'Ghana Card', accept: 'image/jpeg,image/png,application/pdf' },
  { key: 'drivers_license', label: "Driver's license", accept: 'image/jpeg,image/png,application/pdf' },
  { key: 'vehicle_registration', label: 'Vehicle registration document', accept: 'image/jpeg,image/png,application/pdf' },
  { key: 'insurance', label: 'Valid vehicle insurance', accept: 'image/jpeg,image/png,application/pdf' },
  { key: 'driver_photo', label: 'Recent driver photo', accept: 'image/jpeg,image/png,image/webp' },
] as const

function hasAllDriverDocuments(
  documents: Partial<Record<DriverDocumentType, File>>,
): documents is Record<DriverDocumentType, File> {
  return requiredDriverDocuments.every(({ key }) => documents[key] !== undefined)
}

function AccessMessage({ title, detail, action }: { title: string; detail: string; action?: ReactNode }) {
  return <main className="entry-page"><div className="entry-content"><p className="eyebrow">SURESEAT ACCOUNT</p><h1>{title}</h1><p className="entry-detail">{detail}</p>{action}</div></main>
}

function WorkspacePicker() {
  const { snapshot, signOut } = useAuth()
  const [signOutError, setSignOutError] = useState('')
  if (!snapshot) return <AccessMessage title="No workspace is available" detail="Workspace unavailable." action={<a className="button button-primary" href="/login">Sign in <ArrowRight /></a>} />

  const workspaces = getWorkspaceOptions(snapshot)
  const paths = {
    Passenger: '/passenger/home',
    Driver: '/driver/overview',
    Admin: '/admin/overview',
  } as const
  const descriptions = {
    Passenger: 'Passenger workspace.',
    Driver: 'Driver workspace.',
    Admin: 'Admin workspace.',
  } as const

  return (
    <main className="entry-page">
      <div className="entry-content">
        <p className="eyebrow">SURESEAT ACCOUNT</p>
        <h1>Choose a workspace</h1><ManagerLink/>
        <p className="entry-detail">Choose how you want to use SureSeat today.</p>
        {isAccountRestricted(snapshot.profile) && <VerificationNotice />}
        <div className="entry-choices">
          {workspaces.map((workspace) => (
            <a className="panel entry-choice" key={workspace} href={paths[workspace]}>
              <span className="entry-icon"><ShieldCheck /></span>
              <span className="entry-choice-copy"><strong>Continue as {workspace}</strong><small>{descriptions[workspace]}</small></span>
              <ArrowRight />
            </a>
          ))}
          {snapshot.profile.account_status==='active'&&snapshot.roles.every(r=>r==='passenger'||r==='driver') && <a className="button button-secondary" href="/workspace?enroll=1">{snapshot.roles.includes('passenger')?'Profile and services':'Register as passenger'}</a>}
          {snapshot.driverApplicationStatus==='pending'&&<a className="button button-secondary" href="/driver/overview">View pending application</a>}
          {workspaces.length === 0 && <p className="auth-feedback auth-error" role="alert">No approved workspace is assigned. If you have applied to become a Driver, check the application status below.</p>}
        </div>
        {snapshot.driverApplicationStatus && <p className="entry-preview-note">Driver application: <strong>{snapshot.driverApplicationStatus}</strong>{snapshot.driverApplicationStatus !== 'approved' && <> · <a href="/driver-application">View application</a></>}</p>}
        {signOutError && <p className="auth-feedback auth-error" role="alert">{signOutError}</p>}
        <div className="auth-links">{snapshot.roles.includes('passenger')&&!snapshot.roles.includes('driver')&&!snapshot.driverApplicationStatus&&<a href="/driver-application">Apply to become a Driver</a>}<button type="button" className="text-button" onClick={() => {
          const hasAdminAccess = snapshot.roles.includes('super_admin')
            || (snapshot.permissions.length > 0 && snapshot.roles.some((role) => ['administrator', 'department_admin', 'staff'].includes(role)))
          const hasDriverAccess = snapshot.roles.includes('driver')
          const destination = hasAdminAccess ? '/admin/login' : hasDriverAccess ? '/driver/login' : '/passenger/login'
          void signOut().then(() => window.location.assign(destination)).catch((error: unknown) => setSignOutError(toUserFacingError(error, 'We could not sign you out. Please try again.', 'sign-out').message))
        }}>Sign out</button></div>
      </div>
    </main>
  )
}

function VerificationNotice() {
  const { snapshot } = useAuth()
  if (!snapshot) return null
  const deadline = new Date(snapshot.profile.verification_deadline_at)
  const verificationStatus = snapshot.identityVerificationStatus ?? 'not submitted'
  return (
    <section className="auth-feedback auth-warning" aria-label="Account verification status">
      <strong>Passenger booking and subscription actions are restricted until identity verification is approved.</strong>
      <span>Your sign-in and assigned workspace access remain active. Verification: {verificationStatus}. Deadline: {Number.isNaN(deadline.getTime()) ? 'unavailable' : deadline.toLocaleString()}.</span>
      <a href="/passenger/profile-verification">View verification and support options</a>
    </section>
  )
}

function DriverApplication() {
  const { snapshot, applyForDriver } = useAuth()
  const [vehicleType, setVehicleType] = useState('')
  const [vehicleRegistrationNumber, setVehicleRegistrationNumber] = useState('')
  const [seatingCapacity, setSeatingCapacity] = useState('')
  const [experienceYears, setExperienceYears] = useState('0')
  const [routeIds, setRouteIds] = useState<string[]>([])
  const [documents, setDocuments] = useState<Partial<Record<DriverDocumentType, File>>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!hasAllDriverDocuments(documents)) {
      setError('Attach all five required documents before submitting.')
      return
    }
    if (routeIds.length !== 1) {
      setError('Choose one published route you are willing to drive.')
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const applicationId = await applyForDriver({
        vehicleType,
        vehicleRegistrationNumber,
        seatingCapacity: Number(seatingCapacity),
        experienceYears: Number(experienceYears),
        routeIds,
        documents,
      })
      window.location.assign(`/driver-application-submitted?application=${encodeURIComponent(applicationId)}`)
    } catch (submitError) {
      setError(toUserFacingError(submitError, 'Your driver application could not be submitted. Please try again.', 'driver-application').message)
    } finally {
      setBusy(false)
    }
  }

  if (!snapshot) return <AccessMessage title="Sign in to apply" detail="Driver application." action={<a className="button button-primary" href="/login?next=%2Fdriver-application">Sign in <ArrowRight /></a>} />

  if (snapshot.driverApplicationStatus === 'approved') {
    return <AccessMessage title="Driver access is approved" detail="Driver access approved." action={<a className="button button-primary" href="/driver/overview">Open Driver workspace <ArrowRight /></a>} />
  }

  return (
    <main className="entry-page">
      <div className="entry-content">
        <p className="eyebrow">DRIVER APPLICATION</p>
        <h1>Apply to drive with SureSeat</h1>
        <p className="entry-detail">Add your vehicle, route and documents for review.</p>
        <div className="auth-links">{!snapshot.roles.includes('passenger')&&<a href="/workspace?enroll=1">Register as passenger</a>}<button className="text-button" onClick={()=>void getSupabaseClient().auth.signOut({scope:'local'}).then(()=>window.location.replace('/'))}>Sign out</button></div>
        {snapshot.driverApplicationStatus === 'pending'
          ? <><p className="auth-feedback auth-warning" role="status">Your application is pending administrator approval. Driver operations are locked until approval.</p><a className="button button-primary" href="/driver/overview">View Driver Dashboard <ArrowRight /></a><p className="entry-preview-note">You can still update your working route while your application is pending. Active driver operations remain locked until approval.</p><Suspense fallback={<p className="muted" role="status">Loading route preferences…</p>}><DriverRoutePreferences /></Suspense></>
          : <>
              {snapshot.driverApplicationStatus === 'rejected' && <p className="auth-feedback auth-warning" role="status">Your previous application was rejected. Correct your details and submit a new application.</p>}
              {error && <p className="auth-feedback auth-error" role="alert">{error}</p>}
              {notice && <p className="auth-feedback auth-success" role="status">{notice}</p>}
              <form className="auth-form" onSubmit={(event) => void submit(event)}>
                <label className="field">Vehicle type
                  <input value={vehicleType} onChange={(event) => setVehicleType(event.target.value)} maxLength={100} placeholder="e.g. Minibus, van" required />
                </label>
                <label className="field">Vehicle registration number
                  <input value={vehicleRegistrationNumber} onChange={(event) => setVehicleRegistrationNumber(event.target.value)} maxLength={30} placeholder="e.g. GR 1234-24" required />
                </label>
                <label className="field">Passenger seat capacity
                  <input type="number" value={seatingCapacity} onChange={(event) => setSeatingCapacity(event.target.value)} min="1" max="200" step="1" placeholder="e.g. 15" required />
                </label>
                <label className="field">Years of driving experience
                  <input type="number" value={experienceYears} onChange={(event) => setExperienceYears(event.target.value)} min="0" max="80" step="1" required />
                </label>
                <DriverRouteSelector selectedRouteIds={routeIds} onChange={setRouteIds} disabled={busy} />
                <h2>Required documents</h2>
                <p className="entry-detail">Document upload.</p>
                {requiredDriverDocuments.map(({ key, label, accept }) => (
                  <label className="field" key={key}>{label}
                    <input
                      className="document-file-input"
                      type="file"
                      accept={accept}
                      required
                      disabled={busy}
                      onChange={(event) => {
                        const file = event.currentTarget.files?.[0]
                        setDocuments((current) => {
                          const next = { ...current }
                          if (file) next[key] = file
                          else delete next[key]
                          return next
                        })
                      }}
                    />
                    {documents[key] && <small>{documents[key].name}</small>}
                  </label>
                ))}
                <button className="button button-primary auth-submit" disabled={busy}>{busy ? 'Uploading documents…' : 'Submit Driver application'} <ArrowRight /></button>
              </form>
            </>}
        <a className="auth-back-link" href="/workspace">Back to workspace selection</a>
      </div>
    </main>
  )
}

function AuthFailure() {
  const { error, refresh } = useAuth()
  return <AccessMessage title="Account access could not be verified" detail={error || 'Verification unavailable.'} action={<button className="button button-secondary" onClick={() => void refresh().catch(() => undefined)}>Try again</button>} />
}

function AcceptStaffInvitation() {
  const { refresh } = useAuth()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [accepted, setAccepted] = useState(false)
  const token = new URLSearchParams(window.location.search).get('token')?.trim() ?? ''
  async function accept() {
    setBusy(true); setError('')
    try {
      if (!token) throw new Error('This invitation link is missing its secure token. Ask an administrator for a new invitation.')
      const { error: rpcError } = await getSupabaseClient().rpc('accept_admin_invitation', { p_token: token })
      if (rpcError) throw rpcError
      await refresh()
      setAccepted(true)
    } catch (acceptError) {
      setError(acceptError instanceof Error ? acceptError.message : 'The invitation could not be accepted.')
    } finally { setBusy(false) }
  }
  const invitationPath = `${window.location.pathname}${window.location.search}`
  const next = encodeURIComponent(invitationPath)
  return <AccessMessage title={accepted ? 'Staff access is ready' : 'Accept your staff invitation'} detail={error || (accepted ? 'Staff access ready.' : 'Staff invitation.')} action={<div className="button-row"><button className="button button-primary" type="button" onClick={() => accepted ? window.location.assign('/workspace') : void accept()} disabled={busy || accepted || !token}>{accepted ? 'Open workspace' : busy ? 'Accepting invitation…' : 'Accept invitation'}</button>{!accepted && <><a className="button button-secondary" href={`/login?next=${next}&portal=passenger`}>Sign in first</a><a className="text-button" href={`/register?next=${next}`}>Create account</a></>}</div>} />
}

export default function AuthRouter() {
  const { mode, status, snapshot } = useAuth()
  const [pathname, setPathname] = useState(window.location.pathname)
  const query = new URLSearchParams(window.location.search)
  const safeReturnTo = getSafeReturnPath(query.get('next'))
  const resolvedAuthRoute = resolveAuthRoute(pathname)
  const requestedPortal = query.get('portal')
  const callbackHash = new URLSearchParams(window.location.hash.replace(/^#/, ''))
  const callbackError = pathname === '/auth/callback'
    ? query.get('error_description') ?? query.get('error') ?? callbackHash.get('error_description') ?? callbackHash.get('error')
    : null
  const portal = resolvedAuthRoute?.kind === 'login' || resolvedAuthRoute?.kind === 'register'
    ? resolvedAuthRoute.portal
    : requestedPortal === 'driver' || requestedPortal === 'admin' || requestedPortal === 'passenger'
      ? requestedPortal
      : getPortalForWorkspacePath(safeReturnTo ?? '') ?? resolvedAuthRoute?.portal ?? 'passenger'
  const canOpenPortalAfterAuth = snapshot && canSignInToPortal(portal, snapshot)

  useEffect(() => {
    const updatePath = () => setPathname(window.location.pathname)
    window.addEventListener('popstate', updatePath)
    return () => window.removeEventListener('popstate', updatePath)
  }, [])

  useEffect(() => {
    if (mode === 'supabase' && status === 'authenticated' && (
      pathname === '/auth/callback'
      || (canOpenPortalAfterAuth
        && (resolvedAuthRoute?.kind === 'login' || resolvedAuthRoute?.kind === 'register'))
    )) {
      const portalHome: Record<AuthPortal, string> = {
        passenger: '/passenger/home',
        driver: '/driver/overview',
        admin: '/admin/overview',
      }
      if (pathname === '/auth/callback' && snapshot) {
        const requested = safeReturnTo
        const invitationReturn = requested === '/accept-invitation' || requested?.startsWith('/accept-invitation?')
        const allowedReturn = requested === '/driver-application'
          ? snapshot.roles.includes('passenger')
          : invitationReturn || (!!requested && canAccessWorkspacePath(requested, snapshot))
        // Keep the user's selected portal after OAuth. A passenger account that
        // has not yet been approved as a driver should continue to onboarding,
        // rather than being dropped at the generic workspace chooser.
        const driverOnboardingReturn = requested?.startsWith('/driver/')
          && snapshot.roles.includes('passenger')
          && !snapshot.roles.includes('driver')
        const fallbackPath = driverOnboardingReturn
          ? '/driver-application'
          : requested
            ? '/workspace'
            : canAccessWorkspacePath(portalHome[portal], snapshot)
              ? portalHome[portal]
              : portal === 'driver' && snapshot.roles.includes('passenger')
                ? '/driver-application'
                : '/workspace'
        window.location.replace(allowedReturn && requested ? requested : fallbackPath)
        return
      }
      if(snapshot?.roles.includes('driver')&&snapshot.roles.includes('passenger')&&!safeReturnTo){window.location.replace('/workspace');return}
      const portalPath = resolvedAuthRoute ? portalHome[portal] : null
      window.location.replace(portalPath && snapshot && canAccessWorkspacePath(portalPath, snapshot) ? portalPath : '/workspace')
    }
  }, [canOpenPortalAfterAuth, mode, pathname, portal, resolvedAuthRoute, safeReturnTo, snapshot, status])

  if(pathname==='/corporate')return <CorporateServices/>
  if(pathname==='/company'&&mode==='supabase'&&snapshot&&status==='authenticated')return <main className="work-public"><a href="/workspace">← Switch Workspace</a><WorkPortal scope="manage"/></main>
  if (callbackError && status !== 'authenticated') return <AccessMessage
    title="Google sign-in did not finish"
    detail="Sign-in could not finish. Return to the sign-in page and try again."
    action={<a className="button button-primary" href={`/${portal}/login`}>Return to {portal} sign-in <ArrowRight /></a>}
  />
  if (mode === 'invalid' || status === 'error') return <AuthFailure />
  if (mode === 'preview') {
    if (resolvedAuthRoute) return <AuthScreen kind="preview" portal={portal} />
    if (pathname === '/workspace') return <AccessMessage title="Preview workspace" detail="Preview mode." action={<a className="button button-primary" href="/passenger/home">Continue to preview <ArrowRight /></a>} />
    if (pathname === '/driver-application') return <AuthScreen kind="preview" />
    return <App />
  }

  if (status === 'loading') return null
  if(status==='authenticated' && snapshot && !snapshot.roles.length && portal!=='admin' && ['register','login'].includes(resolvedAuthRoute?.kind??''))return snapshot.driverApplicationStatus||snapshot.profile.driver_started_at?<DriverApplication/>:<Enrollment/>
  if (resolvedAuthRoute) {
    return <AuthScreen kind={resolvedAuthRoute.kind as AuthScreenKind} returnTo={safeReturnTo} portal={portal} />
  }
  if (pathname === '/auth/callback') {
    return status === 'authenticated'
      ? null
      : <AccessMessage title="Check your email" detail="Email confirmation." action={<a className="button button-primary" href="/login">Sign in <ArrowRight /></a>} />
  }
  if (status === 'unauthenticated' && (pathname === '/workspace' || pathname === '/accept-invitation' || pathname === '/admin' || pathname.startsWith('/passenger/')
    || pathname.startsWith('/driver/') || pathname.startsWith('/admin/') || pathname === '/driver-application' || pathname === '/driver-application-submitted')) {
    const requested = `${pathname}${window.location.search}`
    return <AuthScreen kind="login" returnTo={requested} portal={getPortalForWorkspacePath(pathname) ?? 'passenger'} />
  }
  if (status === 'unauthenticated') return <App />
  if (!snapshot) return <AuthFailure />

  if (pathname === '/accept-invitation') return <AcceptStaffInvitation />
  const personal=snapshot.roles.every(r=>r==='passenger'||r==='driver')
  const needsService=!snapshot.roles.length&&!snapshot.driverApplicationStatus&&!snapshot.profile.driver_started_at
  const incomplete=!splitName(snapshot.profile.full_name)[1]||!ghPhone(snapshot.profile.phone??'')||!snapshot.profile.phone?.startsWith('+233')
  if(personal && snapshot.profile.account_status==='active' && (needsService || (pathname==='/workspace'&&query.has('enroll')) || (incomplete && ['/passenger/booking','/passenger/my-subscription','/driver-application'].includes(pathname))))return <Enrollment/>
  if (pathname === '/workspace' && !snapshot.roles.length && (snapshot.driverApplicationStatus||snapshot.profile.driver_started_at))return <DriverApplication/>
  if (pathname === '/workspace') return <WorkspacePicker />
  if (pathname === '/driver-application') return <DriverApplication />
  if (pathname === '/driver-application-submitted') {
    return <DriverApplicationStatus applicationId={new URLSearchParams(window.location.search).get('application') ?? undefined} submitted />
  }

  if (pathname === '/admin' || pathname.startsWith('/passenger/') || pathname.startsWith('/driver/') || pathname.startsWith('/admin/')) {
    if (!canAccessWorkspacePath(pathname, snapshot)) {
      return <AccessMessage
        title="This workspace is not available"
        detail={snapshot.driverApplicationStatus === 'pending'
          ? 'Driver application pending.'
          : 'Workspace unavailable.'}
        action={<a className="button button-primary" href="/workspace">Choose an available workspace <ArrowRight /></a>}
      />
    }

    if (isAccountRestricted(snapshot.profile) && pathname === '/passenger/booking') {
      return <main className="entry-page"><div className="entry-content"><VerificationNotice /><h1>Bookings are unavailable</h1><p className="entry-detail">Bookings unavailable.</p><a className="button button-primary" href="/passenger/profile-verification">View verification status <ArrowRight /></a></div></main>
    }
    return <App />
  }

  return <App />
}

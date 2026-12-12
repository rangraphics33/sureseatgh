import { useEffect, useState } from 'react'
import { Bell, Bus, CheckCircle2, Clock3, FileCheck2, Route as RouteIcon, ShieldCheck } from 'lucide-react'
import { sureSeatAuth } from '../../services/auth.ts'
import type { DriverApplicationSummary } from '../../services/auth.ts'
import { getTransportRoutes } from '../../services/transportRoutes.ts'
import type { Route } from '../../data/routes.ts'

export default function PendingDriverOverview({ driverName, onNavigate }: {
  driverName: string
  onNavigate: (section: string) => void
}) {
  const [application, setApplication] = useState<DriverApplicationSummary | null>(null)
  const [routes, setRoutes] = useState<Route[]>([])
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    void Promise.all([sureSeatAuth.getOwnDriverApplicationSummary(), getTransportRoutes().catch(() => [])])
      .then(([summary, availableRoutes]) => {
        if (!active) return
        setApplication(summary)
        setRoutes(availableRoutes)
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Application details could not be loaded.')
      })
    return () => { active = false }
  }, [])

  const selectedRoute = application?.preferredRoutes[0]
  const route = routes.find((item) => item.id === selectedRoute?.id)
  const submittedDocuments = new Set(application?.submittedDocuments ?? [])
  const documentTypes = ['ghana_card', 'drivers_license', 'vehicle_registration', 'insurance', 'driver_photo'] as const

  return <>
    <div className="page-title"><div><p className="eyebrow">DRIVER WORKSPACE</p><h1>Welcome{driverName ? `, ${driverName}` : ''}</h1><p className="muted">Explore your Driver dashboard while your application is reviewed.</p></div><span className="status-pill status-warning">Pending approval</span></div>
    <section className="panel pending-driver-banner">
      <div className="pending-driver-banner-icon"><Clock3 /></div>
      <div><h2>Your Driver Account Is Awaiting Approval</h2><p>Your SureSeat account and dashboard are available. Driver operations remain locked until an authorized administrator approves your application.</p></div>
    </section>
    {error && <p className="auth-feedback auth-error" role="alert">{error}</p>}
    <div className="stats-grid pending-driver-stats">
      <article className="panel stat-card"><div className="stat-top"><span>Application status</span><span className="stat-icon"><ShieldCheck /></span></div><strong>Pending</strong><small>Administrative review required</small></article>
      <article className="panel stat-card"><div className="stat-top"><span>Application reference</span><span className="stat-icon"><FileCheck2 /></span></div><strong>{application?.id.slice(0, 8).toUpperCase() ?? 'Loading'}</strong><small>Keep this reference for support</small></article>
      <article className="panel stat-card"><div className="stat-top"><span>Documents received</span><span className="stat-icon"><CheckCircle2 /></span></div><strong>{submittedDocuments.size}/5</strong><small>Private and available to reviewers</small></article>
    </div>
    <div className="pending-driver-details-grid">
      <section className="panel"><div className="panel-heading"><h2><RouteIcon /> Working route</h2><a className="text-button" href="/driver-application">Edit route</a></div><p><strong>{route ? route.name : selectedRoute?.name ?? 'Route pending'}</strong></p><p className="muted">{route?.via ?? selectedRoute?.via ?? 'Your selected route will appear here.'}</p></section>
      <section className="panel"><div className="panel-heading"><h2><Bus /> Vehicle</h2></div><p><strong>{application?.vehicleType ?? 'Loading vehicle details'}</strong></p><p className="muted">{application ? `${application.vehicleRegistrationNumber} · ${application.seatingCapacity} seats` : 'Your submitted vehicle information will appear here.'}</p></section>
    </div>
    <section className="panel"><div className="panel-heading"><h2>Application review progress</h2><span className="status-pill status-warning">Pending review</span></div><ol className="driver-approval-steps"><li className="complete"><CheckCircle2 />Application submitted</li><li className="current"><Clock3 />Administrator reviews documents and vehicle details</li><li><ShieldCheck />Driver operations activated after approval</li></ol><p className="muted">Submitted {application ? new Date(application.submittedAt).toLocaleString() : '…'}</p></section>
    <section className="panel"><div className="panel-heading"><h2>Document status</h2><span className="muted">Private uploads · reviewer access only</span></div><div className="driver-application-documents">{documentTypes.map((type) => <span className={submittedDocuments.has(type) ? 'document-received' : 'document-missing'} key={type}><FileCheck2 />{type.replaceAll('_', ' ')}: {submittedDocuments.has(type) ? 'Received' : 'Not available'}</span>)}</div></section>
    <div className="panel pending-driver-notifications"><Bell /><div><strong>Notifications</strong><p className="muted">Application decisions and account updates will appear in your notifications and by email when available.</p></div><button className="button button-secondary" type="button" onClick={() => onNavigate('Notifications')}>View notifications</button></div>
    <section className="panel"><div className="section-heading"><div><h2>What you can explore</h2><p className="muted">These operations unlock after approval.</p></div></div><div className="button-row"><button className="button button-secondary" type="button" onClick={() => onNavigate('Assigned Trips')}>Assigned trips</button><button className="button button-secondary" type="button" onClick={() => onNavigate('Boarding Gate')}>Boarding Gate</button><button className="button button-secondary" type="button" onClick={() => onNavigate('Passenger Manifest')}>Passenger manifest</button></div><p className="preview-note">This feature will become available after your driver application has been approved.</p></section>
  </>
}

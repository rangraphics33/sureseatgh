import { useEffect, useState } from 'react'
import { ArrowRight, Bus, CheckCircle2, Clock3, FileCheck2, ShieldCheck } from 'lucide-react'
import { sureSeatAuth } from '../../services/auth.ts'
import type { DriverApplicationSummary, DriverDocumentType } from '../../services/auth.ts'
import { getTransportRoutes } from '../../services/transportRoutes.ts'

const documentLabels: Record<string, string> = {
  ghana_card: 'Ghana Card',
  drivers_license: "Driver's license",
  vehicle_registration: 'Vehicle registration',
  insurance: 'Vehicle insurance',
  driver_photo: 'Driver photo',
}

export default function DriverApplicationStatus({ applicationId, submitted = false }: {
  applicationId?: string
  submitted?: boolean
}) {
  const [application, setApplication] = useState<DriverApplicationSummary | null>(null)
  const [routeNames, setRouteNames] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    void Promise.all([sureSeatAuth.getOwnDriverApplicationSummary(applicationId), getTransportRoutes().catch(() => [])])
      .then(([summary, routes]) => {
        if (!active) return
        setApplication(summary)
        setRouteNames(Object.fromEntries(routes.map((route) => [route.id, `${route.name} via ${route.via}`])))
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Your application details could not be loaded.')
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [applicationId])

  if (loading) return <main className="entry-page"><div className="entry-content" role="status">Loading your Driver application…</div></main>
  if (error || !application) return <main className="entry-page"><div className="entry-content"><p className="eyebrow">DRIVER APPLICATION</p><h1>Application details unavailable</h1><p className="entry-detail">{error || 'We could not find an application linked to this account.'}</p><a className="button button-primary" href="/driver-application">Return to application <ArrowRight /></a></div></main>

  const pending = application.status === 'pending'
  const approved = application.status === 'approved'
  const statusLabel = approved ? 'Approved' : pending ? 'Pending Approval' : 'Rejected'
  const route = application.preferredRoutes[0]
  const documents = new Set(application.submittedDocuments)

  return <main className="entry-page driver-application-status-page">
    <div className="entry-content driver-application-status-content">
      <div className={`driver-application-status-icon ${approved ? 'approved' : pending ? 'pending' : 'rejected'}`}>
        {approved ? <CheckCircle2 /> : pending ? <Clock3 /> : <FileCheck2 />}
      </div>
      <p className="eyebrow">DRIVER APPLICATION · {statusLabel.toUpperCase()}</p>
      <h1>{submitted ? 'Congratulations! Your driver application has been submitted successfully.' : approved ? 'Your driver account is approved.' : pending ? 'Your Driver Account Is Awaiting Approval' : 'Your driver application was not approved.'}</h1>
      <p className="entry-detail">{approved
        ? 'Your driver operations are now available. Continue to your Driver dashboard to review assignments and the Boarding Gate.'
        : pending
          ? 'Thank you for choosing to become a SureSeat driver. Your application and documents are with our team for administrative review. You can explore your dashboard while you wait; active driver operations are enabled only after approval.'
          : application.rejectionReason || 'Review the decision details below. Contact SureSeat support if you need clarification or wish to appeal.'}</p>

      <section className="panel driver-application-summary">
        <div className="section-heading"><div><h2>Application summary</h2><p className="muted">Your account and application status are tracked separately.</p></div><span className={`status-pill ${pending ? 'status-warning' : approved ? 'status-live' : ''}`}>{statusLabel}</span></div>
        <dl className="profile-details">
          <div><dt>Application reference</dt><dd>{application.id.slice(0, 8).toUpperCase()}</dd></div>
          <div><dt>Submitted</dt><dd>{new Date(application.submittedAt).toLocaleString()}</dd></div>
          <div><dt>Working route</dt><dd>{route ? routeNames[route.id] || `${route.name} via ${route.via}` : 'No route saved'}</dd></div>
          <div><dt>Vehicle</dt><dd>{application.vehicleType} · {application.vehicleRegistrationNumber} · {application.seatingCapacity} seats</dd></div>
        </dl>
        <h3 className="driver-application-doc-heading">Submitted documents</h3>
        <div className="driver-application-documents">{Object.entries(documentLabels).map(([type, label]) => <span key={type} className={documents.has(type as DriverDocumentType) ? 'document-received' : 'document-missing'}>{documents.has(type as DriverDocumentType) ? <CheckCircle2 /> : <FileCheck2 />}{label}: {documents.has(type as DriverDocumentType) ? 'Received' : 'Missing'}</span>)}</div>
      </section>

      {pending && <div className="verification-note driver-approval-note"><ShieldCheck /><span><strong>Administrative approval is required</strong><small>Publishing departures, active trip management, passenger manifests, and operational boarding remain locked until an authorized administrator approves your application.</small></span></div>}
      {approved && <div className="verification-note driver-approval-note"><Bus /><span><strong>Driver operations activated</strong><small>Your approved account can access assigned departures, the Boarding Gate, and operational notifications.</small></span></div>}
      <div className="button-row driver-status-actions"><a className="button button-primary" href="/driver/overview">View Driver Dashboard <ArrowRight /></a><a className="button button-secondary" href="/">Return to Homepage</a></div>
      {application.status === 'rejected' && <a className="text-button" href="/driver-application">Review application options</a>}
    </div>
  </main>
}

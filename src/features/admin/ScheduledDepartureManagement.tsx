import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { CalendarDays, Plus, RotateCcw, Ticket } from 'lucide-react'
import type { Route } from '../../data/routes.ts'
import { getTransportRoutes } from '../../services/transportRoutes.ts'
import { transportDepartureService } from '../../services/transportDepartures.ts'
import type { DepartureAssignment, DepartureManifestEntry, TransportDeparture } from '../../services/transportDepartures.ts'

function localDate() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

const emptyForm = { routeId: '', travelDate: localDate(), departureTime: '', assignmentId: '' }

export default function ScheduledDepartureManagement({ onNavigate }: { onNavigate: (section: string) => void }) {
  const [routes, setRoutes] = useState<Route[]>([])
  const [departures, setDepartures] = useState<TransportDeparture[]>([])
  const [assignments, setAssignments] = useState<DepartureAssignment[]>([])
  const [showAllAssignments, setShowAllAssignments] = useState(false)
  const [form, setForm] = useState(emptyForm)
  const [editingId, setEditingId] = useState('')
  const [rescheduling, setRescheduling] = useState<TransportDeparture | null>(null)
  const [rescheduleForm, setRescheduleForm] = useState({ travelDate: '', departureTime: '', assignmentId: '' })
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [manifestDepartureId, setManifestDepartureId] = useState('')
  const [manifest, setManifest] = useState<DepartureManifestEntry[]>([])
  const [manifestLoading, setManifestLoading] = useState(false)
  const [manifestError, setManifestError] = useState('')
  const manifestRequest = useRef(0)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [loadedRoutes, loadedDepartures, loadedAssignments] = await Promise.all([
        getTransportRoutes(),
        transportDepartureService.listUpcoming(),
        transportDepartureService.listEligibleAssignments(),
      ])
      setRoutes(loadedRoutes)
      setDepartures(loadedDepartures)
      setAssignments(loadedAssignments)
      setForm((current) => {
        const routeId = current.routeId || loadedRoutes.find((route) => route.published)?.id || ''
        const defaultAssignment = loadedAssignments.find((item) => item.preferred_route_ids.includes(routeId))
          ?? loadedAssignments.find((item) => item.preferred_route_ids.length === 0)
          ?? loadedAssignments[0]
        return {
          ...current,
          routeId,
          assignmentId: current.assignmentId || (defaultAssignment
            ? `${defaultAssignment.driver_user_id}|${defaultAssignment.vehicle_id}`
            : ''),
        }
      })
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Scheduled departures could not be loaded.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => { void refresh() }, 0)
    return () => window.clearTimeout(timer)
  }, [refresh])

  const publishedRoutes = useMemo(() => routes.filter((route) => route.published), [routes])
  const routeAssignments = useMemo(() => {
    const matches = (assignment: DepartureAssignment) => assignment.preferred_route_ids.includes(form.routeId)
    const noPreference = (assignment: DepartureAssignment) => assignment.preferred_route_ids.length === 0
    const preferred = assignments.filter(matches)
    const unrestricted = assignments.filter(noPreference)
    const otherPreference = assignments.filter((assignment) => !matches(assignment) && !noPreference(assignment))
    return showAllAssignments ? [...preferred, ...unrestricted, ...otherPreference] : [...preferred, ...unrestricted]
  }, [assignments, form.routeId, showAllAssignments])
  const selectedAssignment = assignments.find((assignment) =>
    `${assignment.driver_user_id}|${assignment.vehicle_id}` === form.assignmentId)

  async function togglePassengerManifest(departureId: string) {
    if (manifestDepartureId === departureId) {
      manifestRequest.current += 1
      setManifestDepartureId('')
      setManifest([])
      setManifestError('')
      return
    }
    const requestId = ++manifestRequest.current
    setManifestDepartureId(departureId)
    setManifest([])
    setManifestLoading(true)
    setManifestError('')
    try {
      const rows = await transportDepartureService.listPassengerManifest(departureId)
      if (manifestRequest.current === requestId) setManifest(rows)
    } catch (manifestLoadError) {
      if (manifestRequest.current === requestId) {
        setManifestError(manifestLoadError instanceof Error ? manifestLoadError.message : 'Passenger assignments could not be loaded.')
        setManifest([])
      }
    } finally {
      if (manifestRequest.current === requestId) setManifestLoading(false)
    }
  }

  function editDeparture(departure: TransportDeparture) {
    setRescheduling(null)
    setShowAllAssignments(true)
    setEditingId(departure.id)
    setForm({
      routeId: departure.route_id,
      travelDate: departure.travel_date,
      departureTime: departure.departure_time.slice(0, 5),
      assignmentId: departure.vehicle_id ? `${departure.driver_user_id}|${departure.vehicle_id}` : '',
    })
    setNotice('Editing is available only before bookings have been made.')
  }

  function clearForm() {
    setEditingId('')
    setRescheduling(null)
    setForm({
      ...emptyForm,
      routeId: publishedRoutes[0]?.id ?? '',
      assignmentId: assignments[0]
        ? `${assignments[0].driver_user_id}|${assignments[0].vehicle_id}`
        : '',
    })
    setNotice('')
  }

  function beginReschedule(departure: TransportDeparture) {
    setEditingId('')
    setRescheduling(departure)
    setRescheduleForm({
      travelDate: departure.travel_date,
      departureTime: departure.departure_time.slice(0, 5),
      assignmentId: departure.vehicle_id ? `${departure.driver_user_id}|${departure.vehicle_id}` : '',
    })
    setNotice('Changing this scheduled trip will notify passengers with confirmed bookings.')
    setError('')
  }

  async function submitReschedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const [driverUserId, vehicleId] = rescheduleForm.assignmentId.split('|')
    if (!rescheduling || !driverUserId || !vehicleId) {
      setError('Choose a currently eligible assigned vehicle and driver.')
      return
    }
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await transportDepartureService.reschedule({
        departureId: rescheduling.id,
        travelDate: rescheduleForm.travelDate,
        departureTime: rescheduleForm.departureTime,
        driverUserId,
        vehicleId,
      })
      setRescheduling(null)
      setNotice('Departure rescheduled. Passengers with confirmed bookings have been notified.')
      await refresh()
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Departure could not be rescheduled.')
    } finally {
      setSaving(false)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedAssignment || !routeAssignments.some((assignment) => `${assignment.driver_user_id}|${assignment.vehicle_id}` === form.assignmentId)) {
      setError(showAllAssignments
        ? 'Choose a currently eligible assigned vehicle and driver.'
        : 'Choose an eligible driver who prefers this route, has no route preference, or enable the route override.')
      return
    }
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await transportDepartureService.save({
        departureId: editingId || undefined,
        routeId: form.routeId,
        travelDate: form.travelDate,
        departureTime: form.departureTime,
        driverUserId: selectedAssignment.driver_user_id,
        vehicleId: selectedAssignment.vehicle_id,
      })
      clearForm()
      setNotice(editingId ? 'Scheduled departure updated.' : 'Departure scheduled.')
      await refresh()
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Departure could not be saved.')
    } finally {
      setSaving(false)
    }
  }

  const routeName = (routeId: string) => {
    const route = routes.find((item) => item.id === routeId)
    return route ? `${route.name} via ${route.via}` : 'Route unavailable'
  }
  const assignmentName = (departure: TransportDeparture) => {
    if (departure.driver_application_id) return 'Driver-owned vehicle'
    const assignment = assignments.find((item) => item.driver_user_id === departure.driver_user_id
      && item.vehicle_id === departure.vehicle_id)
    return assignment ? `${assignment.driver_name} · ${assignment.registration_number}` : 'Assignment no longer eligible'
  }

  return <>
      <div className="page-title">
      <div><p className="eyebrow">ADMIN · OPERATIONS</p><h1>Scheduled departures</h1><p className="muted">Schedule exact times for KRAC fleet vehicles. Approved owner-drivers can manage their own Morning or Evening availability from the Driver workspace.</p></div>
      <button className="button button-secondary" type="button" onClick={() => void refresh()} disabled={loading}><RotateCcw size={16} />Refresh</button>
    </div>
    {error && <p className="fleet-feedback fleet-error" role="alert">{error}</p>}
    {notice && <p className="fleet-feedback fleet-success" role="status">{notice}</p>}
    <form className="panel" onSubmit={(event) => void submit(event)}>
      <div className="panel-heading"><h2>{editingId ? 'Edit scheduled departure' : 'Schedule a departure'}</h2>{editingId && <button type="button" className="button button-secondary" onClick={clearForm}>Cancel edit</button>}</div>
      <div className="form-grid">
        <label className="field">Published route
          <select required value={form.routeId} onChange={(event) => setForm({ ...form, routeId: event.target.value })}>
            <option value="">Select route</option>{publishedRoutes.map((route) => <option value={route.id} key={route.id}>{route.name} · {route.via}</option>)}
          </select>
        </label>
        <label className="field">Travel date<input type="date" min={localDate()} required value={form.travelDate} onChange={(event) => setForm({ ...form, travelDate: event.target.value })} /></label>
        <label className="field">Departure time<input type="time" required value={form.departureTime} onChange={(event) => setForm({ ...form, departureTime: event.target.value })} /></label>
        <label className="field">Eligible driver and vehicle
          <select required value={form.assignmentId} onChange={(event) => setForm({ ...form, assignmentId: event.target.value })}>
            <option value="">Select eligible assignment</option>{routeAssignments.map((assignment) => <option value={`${assignment.driver_user_id}|${assignment.vehicle_id}`} key={`${assignment.driver_user_id}|${assignment.vehicle_id}`}>{assignment.driver_name} · {assignment.registration_number} · {assignment.seating_capacity} seats · {assignment.preferred_route_ids.includes(form.routeId) ? 'Preferred route' : assignment.preferred_route_ids.length ? 'Other route preference' : 'No preference set'}</option>)}
          </select>
        </label>
      </div>
      <label className="inline-check"><input type="checkbox" checked={showAllAssignments} onChange={(event) => setShowAllAssignments(event.target.checked)} />Show drivers who prefer a different route</label>
      {selectedAssignment && <p className="muted">Passenger capacity is set from the vehicle record: {selectedAssignment.seating_capacity} seats.</p>}
      {!loading && !routeAssignments.length && assignments.length > 0 && <p className="muted">No assigned drivers prefer this route. Enable the route override to show other drivers.</p>}
      {!loading && !publishedRoutes.length && <p className="muted">Publish a route before scheduling departures.</p>}
      {!loading && !assignments.length && <div className="departure-eligibility-help"><p>No KRAC fleet assignment is ready to schedule. Approved drivers with their own reviewed vehicle can go online from the Driver workspace without a fleet assignment.</p><button className="button button-secondary" type="button" onClick={() => onNavigate('Vehicles')}>Open fleet management</button></div>}
      <button className="button button-primary" disabled={saving || loading || !publishedRoutes.length || !assignments.length}><Plus size={16} />{saving ? 'Saving…' : editingId ? 'Save departure' : 'Schedule departure'}</button>
    </form>
    {rescheduling && <form className="panel" onSubmit={(event) => void submitReschedule(event)}>
      <div className="panel-heading"><div><h2>Reschedule departure</h2><p className="muted">{routeName(rescheduling.route_id)} · existing passenger bookings stay attached to this route.</p></div><button className="button button-secondary" type="button" onClick={() => setRescheduling(null)}>Cancel</button></div>
      <div className="form-grid">
        <label className="field">New travel date<input type="date" min={localDate()} required value={rescheduleForm.travelDate} onChange={(event) => setRescheduleForm({ ...rescheduleForm, travelDate: event.target.value })} /></label>
        <label className="field">New departure time<input type="time" required value={rescheduleForm.departureTime} onChange={(event) => setRescheduleForm({ ...rescheduleForm, departureTime: event.target.value })} /></label>
        <label className="field">Eligible driver and vehicle<select required value={rescheduleForm.assignmentId} onChange={(event) => setRescheduleForm({ ...rescheduleForm, assignmentId: event.target.value })}><option value="">Select eligible assignment</option>{assignments.map((assignment) => <option value={`${assignment.driver_user_id}|${assignment.vehicle_id}`} key={`${assignment.driver_user_id}|${assignment.vehicle_id}`}>{assignment.driver_name} · {assignment.registration_number} · {assignment.seating_capacity} seats</option>)}</select></label>
      </div>
      <p className="muted">The database will verify capacity against each booked route segment. Confirmed passengers will receive an in-app trip update.</p>
      <button className="button button-primary" disabled={saving || loading || !assignments.length}>{saving ? 'Rescheduling…' : 'Save reschedule'}</button>
    </form>}
    <div className="panel">
      <div className="panel-heading"><h2>Upcoming departures</h2><span className="status-pill">{departures.length}</span></div>
      {loading ? <p className="muted" role="status">Loading departures…</p> : departures.length ? <div className="table-scroll"><table><thead><tr><th>Date & time</th><th>Route</th><th>Driver & vehicle</th><th>Capacity</th><th>Status</th><th>Action</th></tr></thead><tbody>{departures.map((departure) => <tr key={departure.id}><td>{departure.travel_date} · {departure.driver_application_id ? departure.departure_time < '12:00' ? 'Morning' : 'Evening' : departure.departure_time.slice(0, 5)}</td><td>{routeName(departure.route_id)}</td><td>{assignmentName(departure)}</td><td>{departure.capacity} seats</td><td>{departure.status}</td><td><div className="button-row compact"><button className="button button-secondary" type="button" onClick={() => void togglePassengerManifest(departure.id)}><Ticket size={15} />{manifestDepartureId === departure.id ? 'Hide passengers' : 'View passengers'}</button>{departure.status === 'scheduled' && <><button className="button button-secondary" type="button" onClick={() => editDeparture(departure)}>Edit</button><button className="button button-secondary" type="button" onClick={() => beginReschedule(departure)}>Reschedule</button></>}</div></td></tr>)}</tbody></table></div> : <div className="empty-state"><CalendarDays /><h3>No upcoming departures</h3><p>Schedule the first departure above after routes and eligible fleet assignments are ready.</p></div>}
      {manifestDepartureId && <section className="departure-manifest" aria-live="polite"><div className="panel-heading"><div><h3>Passengers on this departure</h3><p className="muted">Bookings are automatically attached to the selected driver and vehicle when passengers book this trip.</p></div><span className="status-pill">{manifestLoading ? 'Loading' : manifest.length}</span></div>{manifestError ? <p className="fleet-feedback fleet-error" role="alert">{manifestError}</p> : manifestLoading ? <p className="muted" role="status">Loading confirmed passenger bookings…</p> : manifest.length ? <div className="table-scroll"><table><thead><tr><th>Passenger</th><th>Pickup</th><th>Drop-off</th><th>Booking</th><th>Journey</th></tr></thead><tbody>{manifest.map((passenger) => <tr key={passenger.booking_id}><td>{passenger.passenger_name}</td><td>{passenger.pickup_stop}</td><td>{passenger.dropoff_stop}</td><td>{passenger.booking_status.replaceAll('_', ' ')}</td><td>{passenger.journey_status.replaceAll('_', ' ')}</td></tr>)}</tbody></table></div> : <p className="muted">No confirmed passenger bookings are attached to this departure yet.</p>}</section>}
    </div>
  </>
}

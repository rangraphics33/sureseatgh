import {getSupabaseClient as tripClient} from '../../services/supabaseClient.ts'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Bus, CalendarDays, Check, CheckCircle2, FileCheck2, Navigation, RotateCcw, Ticket, UserRound } from 'lucide-react'
import { SectionSkeleton } from '../../components/Skeleton'
import { transportDriverService } from '../../services/transportDriver.ts'
import type { BoardingVerification, DriverDeparture, DriverManifestEntry } from '../../services/transportDriver.ts'
import DriverAvailability from './DriverAvailability.tsx'

export type DriverSection = 'Overview' | 'Assigned Trips' | 'Passenger Manifest' | 'Active Trip' | 'Boarding Gate'

function formatDateTime(date: string, time: string) {
  const hour = Number(time.slice(0, 2))
  const daypart = Number.isInteger(hour) ? hour < 12 ? 'Morning' : 'Evening' : time.slice(0, 5)
  const value = new Date(`${date}T${time}`)
  return Number.isNaN(value.getTime())
    ? `${date} · ${daypart}`
    : `${value.toLocaleDateString('en-GH', { dateStyle: 'medium' })} · ${daypart}`
}

export default function DriverTransportWorkspace({ section, onNavigate, restricted }: {
  restricted: boolean
  section: DriverSection
  onNavigate: (section: string) => void
}) {
  const [departures, setDepartures] = useState<DriverDeparture[]>([])
  const [selectedDepartureId, setSelectedDepartureId] = useState('')
  const [manifest, setManifest] = useState<DriverManifestEntry[]>([])
  const [boardingCode, setBoardingCode] = useState('')
  const [verifiedPassenger, setVerifiedPassenger] = useState<BoardingVerification | null>(null)
  const [loading, setLoading] = useState(true)
  const [manifestLoading, setManifestLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [cooldownSeconds, setCooldownSeconds] = useState(0)
  const [cooldownDepartureId, setCooldownDepartureId] = useState('')
  const selectedDeparture = departures.find((departure) => departure.id === selectedDepartureId)
  const activeCooldownSeconds = cooldownDepartureId === selectedDepartureId ? cooldownSeconds : 0
  const hasCooldown = cooldownSeconds > 0
  const isScannedQr = /^QR:[0-9a-f]{48}$/.test(boardingCode)
  const hasValidBoardingCredential = isScannedQr || /^[0-9]{4}$/.test(boardingCode)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const rows = await transportDriverService.listMyDepartures()
      setDepartures(rows)
      setSelectedDepartureId((current) => rows.some((row) => row.id === current)
        ? current
        : rows.find((row) => row.status === 'in_progress')?.id
          ?? rows.find((row) => row.status === 'boarding')?.id
          ?? rows.find((row) => row.status === 'scheduled')?.id
          ?? '')
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Assigned departures could not be loaded.')
    } finally {
      setLoading(false)
    }
  }, [])

  const loadManifest = useCallback(async (departureId: string) => {
    if (!departureId) {
      setManifest([])
      return
    }
    setManifestLoading(true)
    try {
      const rows = await transportDriverService.listManifest(departureId)
      setManifest(rows)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Passenger manifest could not be loaded.')
    } finally {
      setManifestLoading(false)
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => { void refresh() }, 0)
    return () => window.clearTimeout(timer)
  }, [refresh])

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadManifest(selectedDepartureId) }, 0)
    return () => window.clearTimeout(timer)
  }, [loadManifest, selectedDepartureId])

  useEffect(() => {
    if (!selectedDepartureId || selectedDeparture?.status !== 'boarding') return
    let cancelled = false
    void transportDriverService.getBoardingVerificationStatus(selectedDepartureId).then((status) => {
      if (!cancelled) {
        setCooldownDepartureId(selectedDepartureId)
        setCooldownSeconds(status.responseCode === 'RATE_LIMITED' ? status.retryAfterSeconds : 0)
      }
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [selectedDepartureId, selectedDeparture?.status])

  useEffect(() => {
    if (!hasCooldown) return
    const timer = window.setInterval(() => setCooldownSeconds((value) => Math.max(0, value - 1)), 1000)
    return () => window.clearInterval(timer)
  }, [hasCooldown])

  const activeDepartures = useMemo(
    () => departures.filter((departure) => departure.status === 'scheduled'
      || departure.status === 'boarding' || departure.status === 'in_progress'),
    [departures],
  )
  const nextDeparture = activeDepartures[0]
  const totalCompletionRequests = departures.reduce((total, departure) => total + departure.completionRequests, 0)

  async function runAction(action: () => Promise<void>, success: string) {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await action()
      setNotice(success)
      await refresh()
      if (selectedDepartureId) await loadManifest(selectedDepartureId)
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'The trip action could not be completed.')
    } finally {
      setSaving(false)
    }
  }

  async function verifyToken() {
    if (!selectedDeparture || !hasValidBoardingCredential) return
    setSaving(true)
    setError('')
    setNotice('')
    setVerifiedPassenger(null)
    try {
      const passenger = await transportDriverService.verifyBoardingCode(selectedDeparture.id, boardingCode)
      if (passenger.responseCode === 'RATE_LIMITED') {
        setCooldownDepartureId(selectedDeparture.id)
        setCooldownSeconds(passenger.retryAfterSeconds)
        setError('Too many unsuccessful attempts. For security reasons, please wait before trying again.')
        return
      }
      if (passenger.responseCode === 'INVALID_CODE') {
        setError('Incorrect boarding code. Please check the code and try again.')
        return
      }
      if (passenger.responseCode !== 'VERIFIED') {
        const safeMessages: Partial<Record<BoardingVerification['responseCode'], string>> = {
          UNAUTHORIZED: 'This departure is unavailable for boarding on your account.',
          DEPARTURE_UNAVAILABLE: 'This departure is unavailable for boarding.',
          TEMPORARILY_UNAVAILABLE: 'Boarding verification is temporarily unavailable. Please try again.',
          BOOKING_UNAVAILABLE: 'This booking is not eligible for boarding.',
          ALREADY_BOARDED: 'This passenger has already been boarded.',
        }
        setError(passenger.reason ?? safeMessages[passenger.responseCode] ?? 'This booking is not eligible for boarding.')
        return
      }
      setVerifiedPassenger(passenger)
      if (!passenger.eligible) setError(passenger.reason ?? 'This passenger cannot board this departure.')
    } catch (verifyError) {
      setError(verifyError instanceof Error ? verifyError.message : 'Boarding code could not be verified. Check the four digits and try again.')
    } finally {
      setSaving(false)
    }
  }

  async function confirmBoarding() {
    if (!selectedDeparture || !verifiedPassenger?.eligible || !hasValidBoardingCredential) return
    await runAction(async () => {
      const result = await transportDriverService.confirmBoarding(selectedDeparture.id, boardingCode)
      if (result.responseCode === 'RATE_LIMITED') {
        setCooldownDepartureId(selectedDeparture.id)
        setCooldownSeconds(result.retryAfterSeconds)
        setError('Too many unsuccessful attempts. For security reasons, please wait before trying again.')
        return
      }
      if (result.responseCode !== 'BOARDED') throw new Error('Passenger boarding could not be confirmed. Verify the code and booking status, then try again.')
      setBoardingCode('')
      setVerifiedPassenger(null)
    }, 'Passenger boarding confirmed and passenger notified.')
  }

  function handleQrToken(token: string) {
    setBoardingCode(token)
    setVerifiedPassenger(null)
    setError('')
  }

  async function openBoarding(departure: DriverDeparture) {
    setSelectedDepartureId(departure.id)
    await runAction(() => transportDriverService.openBoarding(departure.id), 'Boarding is open for this departure.')
  }

  async function finishDeparture(id:string){
    if(!window.confirm('Close this departure? Check that everyone has left the vehicle.'))return
    await runAction(async()=>{
      const {error}=await tripClient().rpc('finish_public_departure',{p_departure_id:id})
      if(error)throw new Error('Resolve outstanding journeys and payment holds before closing the departure.')
    },'Departure completed.')
  }

  async function startDeparture(departure: DriverDeparture) {
    await runAction(() => transportDriverService.startDeparture(departure.id), 'Trip started. Passenger boarding and journey updates are active.')
  }

  async function confirmCompletion(passenger: DriverManifestEntry) {
    await runAction(
      () => transportDriverService.confirmPassengerCompletion(passenger.bookingId),
      `Journey completion confirmed for ${passenger.passengerName}.`,
    )
  }

  function departureCard(departure: DriverDeparture) {
    return <article className="panel assigned-trip" key={departure.id}>
      <div className="section-heading"><div><h2>{departure.routeName} via {departure.routeVia}</h2><p className="muted">{formatDateTime(departure.travelDate, departure.departureTime)}</p></div><span className={`status-pill ${departure.status === 'in_progress' ? 'status-live' : ''}`}>{departure.status.replaceAll('_', ' ')}</span></div>
      <div className="trip-meta"><span>{departure.confirmedPassengers} confirmed journeys · {departure.boardedPassengers} boarded</span><span>{departure.vehicleType} · {departure.vehicleRegistration}</span><span>Vehicle capacity: {departure.capacity}</span></div>
      {departure.status === 'scheduled' && <button className="button button-primary" type="button" disabled={saving} onClick={() => void openBoarding(departure)}>Open boarding <ArrowRight size={16} /></button>}
      {departure.status === 'boarding' && <div className="button-row"><button className="button button-secondary" type="button" onClick={() => { setSelectedDepartureId(departure.id); onNavigate('Passenger Manifest') }}>View passenger manifest <FileCheck2 size={16} /></button><button className="button button-primary" type="button" disabled={saving} onClick={() => { setSelectedDepartureId(departure.id); onNavigate('Active Trip') }}>Prepare departure <ArrowRight size={16} /></button></div>}
      {departure.status === 'in_progress' && <button className="button button-primary" type="button" onClick={() => { setSelectedDepartureId(departure.id); onNavigate('Active Trip') }}>Open active trip <Navigation size={16} /></button>}
    </article>
  }

  return <>
    <div className="page-title">
      <div><p className="eyebrow">DRIVER · OPERATIONS</p><h1>{section === 'Overview' ? 'Driver workspace' : section}</h1><p className="muted">Assigned departures, passenger boarding, and journey completion.</p></div>
      <button className="button button-secondary" type="button" onClick={() => void refresh()} disabled={loading}><RotateCcw size={16} />Refresh</button>
    </div>
    {error && <p className="fleet-feedback fleet-error" role="alert">{error}</p>}
    {notice && <p className="fleet-feedback fleet-success" role="status">{notice}</p>}
    {loading ? <SectionSkeleton variant={section === 'Overview' ? 'table' : 'trips'} /> : <>
      {(section === 'Overview' || section === 'Assigned Trips') && <DriverAvailability />}
      {section === 'Overview' && <>
        <div className="stats-grid">
          <div className="panel stat-card"><div className="stat-top"><span>Upcoming trips</span><span className="stat-icon"><Bus /></span></div><strong>{activeDepartures.length}</strong><small>Assigned to your account</small></div>
          <div className="panel stat-card"><div className="stat-top"><span>Passengers boarded</span><span className="stat-icon"><UserRound /></span></div><strong>{departures.reduce((count, departure) => count + departure.boardedPassengers, 0)}</strong><small>Across listed departures</small></div>
          <div className="panel stat-card"><div className="stat-top"><span>Completion requests</span><span className="stat-icon"><CheckCircle2 /></span></div><strong>{totalCompletionRequests}</strong><small>Awaiting driver confirmation</small></div>
        </div>
        {nextDeparture ? <div className="panel panel-action"><div><h2>Next departure</h2><p className="muted">{nextDeparture.routeName} via {nextDeparture.routeVia} · {formatDateTime(nextDeparture.travelDate, nextDeparture.departureTime)}</p><span className="preview-note">{nextDeparture.confirmedPassengers} confirmed journeys · {nextDeparture.capacity} vehicle seats</span></div><button className="button button-primary" onClick={() => onNavigate(nextDeparture.status === 'in_progress' ? 'Active Trip' : 'Assigned Trips')}>Open trip <ArrowRight size={16} /></button></div> : <div className="panel"><p className="muted">No upcoming departure is assigned to you.</p></div>}
        <button className="button button-secondary" type="button" onClick={() => onNavigate('Assigned Trips')}>View assigned trips</button>
      </>}

      {section === 'Assigned Trips' && <>
        <div className="card-list">{activeDepartures.map(departureCard)}</div>
        {!activeDepartures.length && <div className="empty-state"><CalendarDays /><h3>No upcoming departures</h3><p>When a passenger searches a date that matches your online route and daypart, a dated trip will appear here. Operations can also schedule a trip using a KRAC vehicle.</p></div>}
      </>}

      {(section === 'Passenger Manifest' || section === 'Active Trip' || section === 'Boarding Gate') && <>
        <div className="panel">
          <label className="field">Assigned departure
            <select value={selectedDepartureId} onChange={(event) => setSelectedDepartureId(event.target.value)}>
              <option value="">Select a departure</option>
              {departures.map((departure) => <option key={departure.id} value={departure.id}>{departure.routeName} · {formatDateTime(departure.travelDate, departure.departureTime)} · {departure.status.replaceAll('_', ' ')}</option>)}
            </select>
          </label>
          {selectedDeparture && <div className="panel-heading"><div><h2>{selectedDeparture.routeName} via {selectedDeparture.routeVia}</h2><p className="muted">{selectedDeparture.vehicleType} · {selectedDeparture.vehicleRegistration} · {formatDateTime(selectedDeparture.travelDate, selectedDeparture.departureTime)}</p></div><span className="status-pill">{selectedDeparture.status.replaceAll('_', ' ')}</span></div>}
          {selectedDeparture?.status === 'scheduled' && <button className="button button-primary" type="button" disabled={saving} onClick={() => void openBoarding(selectedDeparture)}>Open boarding</button>}
          {selectedDeparture?.status === 'boarding' && <div className="button-row"><button className="button button-primary" type="button" disabled={saving} onClick={() => void startDeparture(selectedDeparture)}><Navigation size={16} />Start trip</button><span className="muted">Board confirmed passengers by checking their booking codes below.</span></div>}
          {!selectedDeparture && <p className="muted">Select one of your assigned departures to view its passengers and trip actions.</p>}
        </div>

        {selectedDeparture && selectedDeparture.status === 'boarding' && (section === 'Boarding Gate' || section === 'Passenger Manifest' || section === 'Active Trip') && <div className="panel driver-boarding-panel">
          <div><p className="eyebrow">DRIVER · BOARDING GATE</p><h2>Verify passenger boarding</h2><p className="muted">Scan the passenger QR code or enter the four-digit boarding code shown in My Trips. Both methods use the same server verification.</p></div>
          {section === 'Boarding Gate' && <div className="boarding-progress-summary"><div><strong>{selectedDeparture.confirmedPassengers}</strong><small>Passengers expected</small></div><div><strong>{selectedDeparture.boardedPassengers}</strong><small>Already boarded</small></div><div><strong>{Math.max(0, selectedDeparture.confirmedPassengers - selectedDeparture.boardedPassengers)}</strong><small>Yet to board</small></div><progress value={selectedDeparture.confirmedPassengers ? selectedDeparture.boardedPassengers : 0} max={Math.max(1, selectedDeparture.confirmedPassengers)} aria-label="Boarding progress" /></div>}
          <DriverBoardingScanner onToken={handleQrToken} />
          <form className="inline-form" onSubmit={(event) => { event.preventDefault(); void verifyToken() }}>
            <label className="field">4-digit boarding code<input autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} minLength={4} value={isScannedQr ? '' : boardingCode} onChange={(event) => { setBoardingCode(event.target.value.replace(/[^0-9]/g, '').slice(0, 4)); setVerifiedPassenger(null) }} placeholder="0000" required={!isScannedQr} /></label>
            {isScannedQr && <p className="muted" role="status">QR code scanned. Verify the passenger to continue.</p>}
            <button className="button button-secondary" type="submit" disabled={saving || (activeCooldownSeconds > 0 && !isScannedQr) || !hasValidBoardingCredential}><Check size={16} />{saving ? 'Verifying…' : isScannedQr ? 'Verify scanned QR' : activeCooldownSeconds > 0 ? `Try again in ${String(Math.floor(activeCooldownSeconds / 60)).padStart(2, '0')}:${String(activeCooldownSeconds % 60).padStart(2, '0')}` : 'Verify passenger'}</button>
          </form>
          {activeCooldownSeconds > 0 && <p className="fleet-feedback fleet-error" role="status">Too many unsuccessful attempts. For security reasons, please wait before trying again. Try again in {String(Math.floor(activeCooldownSeconds / 60)).padStart(2, '0')}:{String(activeCooldownSeconds % 60).padStart(2, '0')}.</p>}
          {verifiedPassenger && <div className={`boarding-verification ${verifiedPassenger.eligible ? 'is-eligible' : 'is-ineligible'}`} role={verifiedPassenger.eligible ? 'status' : 'alert'}>
            <h3>{verifiedPassenger.eligible ? 'Passenger verified' : verifiedPassenger.reason ?? 'Boarding not allowed'}</h3>
            <dl><div><dt>Passenger</dt><dd>{verifiedPassenger.passengerName}</dd></div><div><dt>Booking reference</dt><dd>{verifiedPassenger.bookingReference}</dd></div><div><dt>Passengers</dt><dd>{verifiedPassenger.passengerCount}</dd></div><div><dt>Route</dt><dd>{verifiedPassenger.pickupStop} → {verifiedPassenger.dropoffStop}</dd></div><div><dt>Payment</dt><dd>{verifiedPassenger.paymentStatus.replaceAll('_', ' ')}</dd></div><div><dt>Boarding</dt><dd>{verifiedPassenger.boardingStatus.replaceAll('_', ' ')}</dd></div></dl>
            {verifiedPassenger.eligible && <button className="button button-primary" type="button" disabled={saving} onClick={() => void confirmBoarding()}>{saving ? 'Confirming…' : 'Confirm boarding'}</button>}
          </div>}
        </div>}

        {selectedDeparture && <div className="panel">
          {restricted && selectedDeparture?.status === 'in_progress' && <div className="fleet-feedback fleet-error" role="status">
            <p>Account restricted. Check Ghana Card verification in Driver Profile before confirming drop-offs or closing this departure. Reload after approval. If already verified, contact support.</p>
            <button type="button" className="button button-secondary" onClick={() => onNavigate('Driver Profile')}>Open Driver Profile</button>
          </div>}
          {selectedDeparture?.status==='in_progress'&&<div className="button-row"><p>Confirm drop-offs only while safely parked.</p><button className="button button-secondary" disabled={restricted||saving||manifestLoading||manifest.some(p=>['boarded','completion_requested'].includes(p.journeyStatus))} onClick={()=>void finishDeparture(selectedDeparture.id)}>Complete departure</button></div>}
          <div className="panel-heading"><h2>Passenger manifest</h2><span className="status-pill">{manifest.length}</span></div>
          {manifestLoading ? <p className="muted" role="status">Loading passenger manifest…</p> : manifest.length ? <div className="table-scroll"><table><thead><tr><th>Passenger</th><th>Pickup</th><th>Drop-off</th><th>Journey</th>{section === 'Active Trip' && <th>Action</th>}</tr></thead><tbody>{[...manifest].sort((a,b)=>section==='Active Trip'?a.dropoffStop.localeCompare(b.dropoffStop):0).map((passenger) => <tr key={passenger.bookingId}><td>{passenger.passengerName}</td><td>{passenger.pickupStop}</td><td>{passenger.dropoffStop}</td><td><span className="status-pill">{passenger.journeyStatus.replaceAll('_', ' ')}</span></td>{section === 'Active Trip' && <td>{passenger.journeyStatus === 'completion_requested' ? <button className="button button-secondary" type="button" disabled={saving || restricted} onClick={() => void confirmCompletion(passenger)}>Confirm drop-off</button> : passenger.journeyStatus === 'completed' ? 'Completed' : passenger.journeyStatus === 'boarded' ? 'On board' : 'Waiting to board'}</td>}</tr>)}</tbody></table></div> : <div className="empty-state"><Ticket /><h3>No confirmed passengers yet</h3><p>Confirmed paid bookings will appear here, ordered by pickup stop.</p></div>}
          <p className="muted">Board only passengers who present a valid booking code. Confirm a completion request after the passenger has left the vehicle.</p>
        </div>}
      </>}
    </>}
  </>
}

type ScannedCode = { rawValue?: string }
type QrDetector = { detect(source: HTMLVideoElement): Promise<ScannedCode[]> }
type QrDetectorWindow = Window & {
  BarcodeDetector?: new (options: { formats: string[] }) => QrDetector
}

function DriverBoardingScanner({ onToken }: { onToken: (token: string) => void }) {
  const [active, setActive] = useState(false)
  const [scannerError, setScannerError] = useState('')
  const videoRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    if (!active) return
    let stopped = false
    let animationFrame = 0
    let stream: MediaStream | null = null
    const videoElement = videoRef.current
    const Detector = (window as QrDetectorWindow).BarcodeDetector

    if (!Detector || !videoElement) return

    const detector = new Detector({ formats: ['qr_code'] })
    const scan = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
        if (stopped) {
          stream.getTracks().forEach((track) => track.stop())
          return
        }
        videoElement.srcObject = stream
        await videoElement.play()
        setScannerError('')
        const detectNext = async () => {
          if (stopped) return
          try {
            const results = await detector.detect(videoElement)
            const token = results.find((result) => result.rawValue)?.rawValue
            if (token) {
              onToken(token)
              setActive(false)
              return
            }
          } catch {
            setScannerError('Could not read that QR code. Keep it in view or enter the token manually.')
          }
          animationFrame = window.requestAnimationFrame(() => { void detectNext() })
        }
        void detectNext()
      } catch (cameraError) {
        if (!stopped) {
          const message = cameraError instanceof Error && cameraError.name === 'NotAllowedError'
            ? 'Camera permission was denied. Allow camera access or enter the token manually.'
            : 'Camera could not be opened. Enter the four-digit boarding code manually.'
          setScannerError(message)
          setActive(false)
        }
      }
    }
    void scan()
    return () => {
      stopped = true
      window.cancelAnimationFrame(animationFrame)
      stream?.getTracks().forEach((track) => track.stop())
      videoElement.srcObject = null
    }
  }, [active, onToken])

  function toggleScanner() {
    if (active) {
      setActive(false)
      return
    }
    if (!(window as QrDetectorWindow).BarcodeDetector) {
      setScannerError('QR scanning is not supported in this browser. Enter the four-digit boarding code manually.')
      return
    }
    setScannerError('')
    setActive(true)
  }

  return <div className="boarding-scanner">
    <button className="button button-secondary" type="button" onClick={toggleScanner}>
      {active ? 'Stop QR scanner' : 'Scan QR code'}
    </button>
    {active && <video ref={videoRef} className="boarding-camera" autoPlay muted playsInline aria-label="Camera scanning passenger QR code" />}
    {scannerError && <p role="alert" className="fleet-feedback fleet-error">{scannerError}</p>}
  </div>
}

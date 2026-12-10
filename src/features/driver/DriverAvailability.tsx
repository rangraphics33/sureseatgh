import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Check, Radio, Route as RouteIcon } from 'lucide-react'
import { driverRoutePreferenceService } from '../../services/driverRoutePreferences.ts'
import type { DepartureWindow, DriverRoutePreference } from '../../services/driverRoutePreferences.ts'

const departureWindows: DepartureWindow[] = ['Morning', 'Evening']

export default function DriverAvailability() {
  const [routes, setRoutes] = useState<DriverRoutePreference[]>([])
  const [windows, setWindows] = useState<DepartureWindow[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let active = true
    void Promise.all([
      driverRoutePreferenceService.listMine(),
      driverRoutePreferenceService.listAvailability(),
    ])
      .then(([preferences, availability]) => {
        if (!active) return
        setRoutes(preferences)
        setWindows(availability)
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Driver availability could not be loaded.')
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  function toggleWindow(window: DepartureWindow) {
    setWindows((current) => current.includes(window)
      ? current.filter((value) => value !== window)
      : [...current, window])
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await driverRoutePreferenceService.setAvailability(windows)
      setNotice(windows.length
        ? `You are online for ${windows.join(' and ')} on ${routes[0]?.route_name}. Availability stays active until you go offline.`
        : 'You are offline. Trips with existing passenger bookings remain assigned to you.')
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Driver availability could not be saved.')
    } finally {
      setSaving(false)
    }
  }

  return <section className="panel driver-departure-publisher">
    <div className="panel-heading"><div><h2>Driver availability</h2><p className="muted">Go online for a daypart on your working route. Availability remains active until you go offline.</p></div><Radio /></div>
    {error && <p className="auth-feedback auth-error" role="alert">{error}</p>}
    {notice && <p className="auth-feedback auth-success" role="status"><Check />{notice}</p>}
    {loading ? <p className="muted" role="status">Loading your route and availability…</p>
      : routes.length === 1 ? <>
        <p className="driver-publisher-route"><RouteIcon size={17} /><strong>{routes[0].route_name}</strong><span>via {routes[0].via}</span></p>
        <form onSubmit={(event) => void save(event)}>
          <fieldset className="field departure-field">
            <legend>Choose when you are available</legend>
            <div className="choice-row">
              {departureWindows.map((window) => <label className={`choice ${windows.includes(window) ? 'selected' : ''}`} key={window}>
                <input type="checkbox" checked={windows.includes(window)} disabled={saving} onChange={() => toggleWindow(window)} />
                <span className="choice-label"><strong>{window}</strong><small>Passengers see this daypart</small></span>
              </label>)}
            </div>
          </fieldset>
          <p className="preview-note">Passengers choose their own travel date and make a separate booking for each trip. Your exact clock time is not shown.</p>
          <div className="button-row"><button className="button button-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : windows.length ? 'Save availability' : 'Go offline'}</button></div>
        </form>
      </> : <div className="empty-state"><RouteIcon /><h3>Choose your working route first</h3><p>Save exactly one published route in Profile &amp; Verification. Once approved, you can go online without waiting for a KRAC vehicle assignment.</p></div>}
  </section>
}

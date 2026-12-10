import { useEffect, useState } from 'react'
import { Check, MapPin, Search } from 'lucide-react'
import { getTransportRoutes } from '../../services/transportRoutes.ts'
import type { Route } from '../../data/routes.ts'

export default function DriverRouteSelector({ selectedRouteIds, onChange, disabled = false }: {
  selectedRouteIds: string[]
  onChange: (routeIds: string[]) => void
  disabled?: boolean
}) {
  const [routes, setRoutes] = useState<Route[]>([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    void getTransportRoutes().then((rows) => {
      if (active) setRoutes(rows.filter((route) => route.published))
    }).catch((loadError: unknown) => {
      if (active) setError(loadError instanceof Error ? loadError.message : 'Published routes could not be loaded.')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  const filteredRoutes = routes.filter((route) => `${route.name} ${route.via} ${route.stops.join(' ')}`
    .toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const selectedRoute = routes.find((route) => selectedRouteIds.includes(route.id))

  return <fieldset className="field driver-route-selector" disabled={disabled}>
    <legend>Choose your working route</legend>
    <p className="muted">Choose one route. You can change it later. Passengers can book after you publish a departure and your vehicle is approved.</p>
    {loading ? <p className="muted" role="status">Loading published routes…</p>
      : error ? <p className="auth-feedback auth-error" role="alert">{error}</p>
    : routes.length ? <>
      <label className="driver-route-search"><Search size={17} /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a route or stop" aria-label="Search published routes" /></label>
      {selectedRoute && <div className="driver-selected-route" role="status"><Check size={17} /><span><small>Selected route</small><strong>{selectedRoute.name}</strong></span><span className="driver-route-via">via {selectedRoute.via}</span></div>}
      {filteredRoutes.length ? <div className="driver-route-choice-list">{filteredRoutes.map((route) => <label className={`driver-route-card ${selectedRouteIds.includes(route.id) ? 'selected' : ''}`} key={route.id}>
          <input type="radio" name="driver-preferred-route" checked={selectedRouteIds.includes(route.id)} onChange={() => onChange([route.id])} />
          <span className="driver-route-card-icon"><MapPin size={18} /></span>
          <span className="driver-route-card-copy"><strong>{route.name}</strong><small>via {route.via}</small><small>{route.stops.length} stops · {route.stops[0]} to {route.stops.at(-1)}</small></span>
          <span className="driver-route-card-state">{selectedRouteIds.includes(route.id) ? <><Check size={15} />Selected</> : 'Choose route'}</span>
        </label>)}</div>
        : <p className="auth-feedback auth-warning" role="status">No published route or stop matches “{query}”. Try another search.</p>}
      </>
          : <p className="auth-feedback auth-warning" role="status">No published routes are available yet. An administrator must publish a route before drivers can choose it.</p>}
  </fieldset>
}

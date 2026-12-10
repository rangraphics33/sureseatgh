import { useEffect, useState } from 'react'
import { Check, Route as RouteIcon } from 'lucide-react'
import { driverRoutePreferenceService } from '../../services/driverRoutePreferences.ts'
import DriverRouteSelector from './DriverRouteSelector.tsx'

export default function DriverRoutePreferences() {
  const [selected, setSelected] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let active = true
    void driverRoutePreferenceService.listMine()
      .then((preferences) => {
        if (!active) return
        if (preferences.length === 1) setSelected([preferences[0].route_id])
        else if (preferences.length > 1) {
          setSelected([])
          setNotice('More than one route was saved on your account. Choose one route below and save it to continue.')
        }
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Preferred routes could not be loaded.')
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true); setError(''); setNotice('')
    try {
      await driverRoutePreferenceService.save(selected)
      setNotice('Your working route was saved. Once approved, you can go online for Morning or Evening without a KRAC vehicle assignment.')
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Preferred routes could not be saved.')
    } finally { setSaving(false) }
  }

  return <section className="panel profile-form driver-route-preferences">
    <div className="panel-heading"><div><h2>Your working route</h2><p className="muted">Choose one route you can serve. Approved drivers with their own approved vehicle can go online for Morning or Evening; KRAC can separately assign a company vehicle.</p></div><RouteIcon /></div>
    {error && <p className="auth-feedback auth-error" role="alert">{error}</p>}
    {notice && <p className="auth-feedback auth-success" role="status"><Check />{notice}</p>}
    {loading ? <p className="muted" role="status">Loading your route preferences…</p>
      : <form onSubmit={(event) => void save(event)}>
        <DriverRouteSelector selectedRouteIds={selected} onChange={setSelected} disabled={saving} />
        <div className="button-row"><button className="button button-primary" type="submit" disabled={saving || selected.length !== 1}>{saving ? 'Saving…' : 'Save working route'}</button></div>
      </form>}
  </section>
}

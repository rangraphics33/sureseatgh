import { useEffect, useMemo, useState } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import { getSupabaseClient } from '../../services/supabaseClient.ts'
import { formatGhs } from '../../utils/pricing.ts'

interface ReportRow { category: string; metric: string; value_count: number | string; amount_minor: number | string | null }
const today = new Date()
const iso = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const monthStart = iso(new Date(today.getFullYear(), today.getMonth(), 1))

export default function AdminReports({ canReadReports }: { canReadReports: boolean }) {
  const [from, setFrom] = useState(monthStart)
  const [to, setTo] = useState(iso(today))
  const [search, setSearch] = useState('')
  const [rows, setRows] = useState<ReportRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const isLoading = canReadReports && loading
  useEffect(() => {
    if (!canReadReports) return
    let active = true
    void Promise.resolve().then(() => getSupabaseClient().rpc('admin_transport_reports', { p_from: from, p_to: to }))
      .then(({ data, error: rpcError }) => {
        if (!active) return
        if (rpcError) { setError('Reports could not be loaded. Check your report permissions and try again.'); return }
        setRows((data ?? []) as ReportRow[]); setError('')
      }).catch(() => { if (active) setError('Reports could not be loaded. Check your connection and try again.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [from, to, reload, canReadReports])
  const visible = useMemo(() => rows.filter((row) => `${row.category} ${row.metric}`.toLowerCase().includes(search.toLowerCase())), [rows, search])

  function refresh() { setLoading(true); setError(''); setReload((value) => value + 1) }
  function exportCsv() {
    const cells = [['Category', 'Metric', 'Count', 'Amount (minor units)'], ...visible.map((row) => [row.category, row.metric, row.value_count, row.amount_minor ?? ''])]
    const blob = new Blob([cells.map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob); const link = document.createElement('a')
    link.href = url; link.download = `sureseat-report-${from}-to-${to}.csv`; link.click(); URL.revokeObjectURL(url)
  }

  return <>
    <div className="page-title"><div><p className="eyebrow">ADMIN · INSIGHTS</p><h1>Reports & analytics</h1><p className="muted">Aggregated Supabase data available to your assigned permissions.</p></div><div className="button-row"><button className="button button-secondary" onClick={refresh} disabled={isLoading}><RefreshCw />Refresh</button><button className="button button-secondary" onClick={exportCsv} disabled={isLoading || !visible.length}><Download />Export CSV</button></div></div>
    {!canReadReports ? <div className="panel"><h2>No report access</h2><p className="muted">Your account needs one or more report permissions, such as passengers.read, bookings.read, subscriptions.read, reports.read, or audit.read.</p></div> : <>
      <section className="panel"><div className="form-grid"><label className="field">From<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label><label className="field">To<input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label><label className="field">Search reports<input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Bookings, route, payment…" /></label></div><p className="muted">The report window is limited to 367 days. Amounts are derived from verified payments and shown in GHS.</p></section>
      {error && <div className="panel auth-feedback auth-error" role="alert">{error}</div>}
      {isLoading ? <div className="panel"><p className="muted" role="status">Loading authorized reports…</p></div> : visible.length === 0 ? <div className="panel"><h2>{rows.length === 0 ? 'No records for this period' : 'No matching report rows'}</h2><p className="muted">{rows.length === 0 ? 'The selected date range has no accessible records, or no rows were recorded.' : 'Try a different search.'}</p></div> : <div className="panel table-scroll"><table><thead><tr><th>Category</th><th>Metric</th><th>Count</th><th>Payment total</th></tr></thead><tbody>{visible.map((row) => <tr key={`${row.category}:${row.metric}`}><td>{row.category}</td><td>{row.metric}</td><td>{Number(row.value_count).toLocaleString()}</td><td>{row.amount_minor === null ? '—' : formatGhs(Number(row.amount_minor) / 100)}</td></tr>)}</tbody></table></div>}
    </>}
  </>
}

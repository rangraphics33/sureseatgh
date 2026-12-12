import { useEffect, useMemo, useState } from 'react'
import { Download, RotateCcw } from 'lucide-react'
import { auditLogService } from '../../services/auditLogs.ts'
import type { AuditLogEntry } from '../../services/auditLogs.ts'

const PAGE_SIZE = 50

function redactDetails(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactDetails)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => {
    const sensitive = /secret|password|token|document|object_path|authorization|api.?key/i.test(key)
    return [key, sensitive ? '[redacted]' : redactDetails(item)]
  }))
}

function csvCell(value: unknown) { return `"${String(value ?? '').replaceAll('"', '""')}"` }

export default function AuditLogManagement() {
  const [result, setResult] = useState<{ key: string; items: AuditLogEntry[]; total: number; error: string } | null>(null)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [action, setAction] = useState('')
  const [actor, setActor] = useState('')
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const filters = useMemo(() => ({ from, to, action, actor, page, pageSize: PAGE_SIZE }), [from, to, action, actor, page])
  const requestKey = JSON.stringify([filters, reload])
  const loading = result?.key !== requestKey
  const current = result?.key === requestKey ? result : null
  const items = current?.items ?? []
  const total = current?.total ?? 0
  const error = current?.error ?? ''
  useEffect(() => {
    let active = true
    void auditLogService.list(filters).then((result) => {
      if (active) setResult({ key: requestKey, items: result.items, total: result.total, error: '' })
    }).catch(() => { if (active) setResult({ key: requestKey, items: [], total: 0, error: 'We couldn’t load the audit log. Check that your account has audit.read, then try again.' }) })
    return () => { active = false }
  }, [filters, requestKey])

  function exportCsv() {
    const rows = [
      ['Created at', 'Action', 'Actor ID', 'Subject ID', 'Details'],
      ...items.map((entry) => [entry.created_at, entry.action, entry.actor_id ?? '', entry.subject_user_id ?? '', JSON.stringify(redactDetails(entry.details))]),
    ]
    const blob = new Blob([rows.map((row) => row.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a'); link.href = url; link.download = `sureseat-audit-${new Date().toISOString().slice(0, 10)}.csv`; link.click()
    URL.revokeObjectURL(url)
  }

  return <>
    <div className="page-title"><div><p className="eyebrow">ADMIN · GOVERNANCE</p><h1>Audit logs</h1><p className="muted">Authorized administrative actions from the existing audit log.</p></div><div className="button-row"><button className="button button-secondary" onClick={() => setReload((n) => n + 1)} disabled={loading}><RotateCcw />Refresh</button><button className="button button-secondary" onClick={exportCsv} disabled={loading || !items.length}><Download />Export this page</button></div></div>
    <section className="panel"><div className="form-grid"><label className="field">From<input type="date" value={from} onChange={(event) => { setFrom(event.target.value); setPage(1) }} /></label><label className="field">To<input type="date" value={to} onChange={(event) => { setTo(event.target.value); setPage(1) }} /></label><label className="field">Action contains<input value={action} onChange={(event) => { setAction(event.target.value); setPage(1) }} placeholder="driver.approved" /></label><label className="field">Actor user ID<input value={actor} onChange={(event) => { setActor(event.target.value); setPage(1) }} placeholder="UUID" /></label></div></section>
    {error && <div className="panel auth-feedback auth-error" role="alert">{error}</div>}
    <section className="panel">{loading ? <p className="muted" role="status">Loading audit records…</p> : !items.length ? <p className="muted">No audit records match these filters.</p> : <div className="table-scroll"><table><thead><tr><th>Date</th><th>Action</th><th>Actor</th><th>Subject</th><th>Details</th></tr></thead><tbody>{items.map((entry) => <tr key={entry.id}><td>{new Date(entry.created_at).toLocaleString()}</td><td>{entry.action}</td><td>{entry.actor_id ?? 'System'}</td><td>{entry.subject_user_id ?? '—'}</td><td><pre>{JSON.stringify(redactDetails(entry.details), null, 2)}</pre></td></tr>)}</tbody></table></div>}
      <div className="button-row"><span className="muted">{total} matching records · page {page}</span><button className="button button-secondary" disabled={loading || page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button><button className="button button-secondary" disabled={loading || page * PAGE_SIZE >= total} onClick={() => setPage((p) => p + 1)}>Next</button></div>
    </section>
  </>
}

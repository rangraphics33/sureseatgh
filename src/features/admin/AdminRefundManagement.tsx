import { useEffect, useState } from 'react'
import { getSupabaseClient } from '../../services/supabaseClient.ts'
import { formatGhs } from '../../utils/pricing.ts'

interface RefundRow { refund_id: string; passenger_user_id: string; payment_type: string; payment_reference: string; booking_reference: string | null; amount_minor: number | string; requested_amount_minor: number | string; original_amount_minor: number | string; currency: string; status: string; reason: string; decision_note: string | null; created_at: string; provider_domain: string }

export default function AdminRefundManagement() {
  const [rows, setRows] = useState<RefundRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const { data, error: rpcError } = await getSupabaseClient().rpc('admin_list_transport_refunds')
        if (!active) return
        if (rpcError) setError('Refund requests could not be loaded. Your account needs refund access.')
        else { setRows((data ?? []) as RefundRow[]); setError('') }
      } catch { if (active) setError('Refund requests could not be loaded. Check your connection and try again.') }
      finally { if (active) setLoading(false) }
    })()
    return () => { active = false }
  }, [reload])
  async function review(row: RefundRow, decision: 'approved' | 'rejected') {
    const amount = decision === 'approved' ? Number(row.requested_amount_minor) : null
    const { error: reviewError } = await getSupabaseClient().rpc('review_transport_refund', {
      p_refund_id: row.refund_id, p_decision: decision, p_amount_minor: amount,
      p_decision_note: decision === 'rejected' ? 'Reviewed by SureSeat support.' : null,
    })
    if (reviewError) { setError('The refund decision could not be saved. Refresh and try again.'); return }
    if (decision === 'approved') {
      const { error: processError } = await getSupabaseClient().functions.invoke('process-transport-refund', { body: { refundId: row.refund_id } })
      if (processError) setError('Approved, but provider processing could not be confirmed. Check this refund’s status before retrying.')
      else setNotice('Refund approved and sent to Paystack for processing.')
    } else setNotice('Refund request declined.')
    setLoading(true); setReload((value) => value + 1)
  }
  async function retry(row: RefundRow) {
    const { error: processError } = await getSupabaseClient().functions.invoke('process-transport-refund', { body: { refundId: row.refund_id } })
    if (processError) setError('Provider status could not be confirmed. Refresh and try again later.')
    else setNotice('Paystack status checked. The refund record is refreshing.')
    setLoading(true); setReload((value) => value + 1)
  }
  return <>
    <header className="page-title"><p className="eyebrow">ADMIN · FINANCE</p><h1>Refund requests</h1><p className="muted">Review passenger requests and track Paystack status.</p></header>
    {notice && <p className="auth-feedback" role="status">{notice}</p>}{error && <p className="auth-feedback auth-error" role="alert">{error}</p>}
    {loading ? <div className="panel"><p className="muted" role="status">Loading refund requests…</p></div> : rows.length === 0 ? <div className="panel"><h2>No refund requests</h2><p className="muted">New passenger refund requests will appear here.</p></div> : <div className="card-list">{rows.map((row) => <article className="panel" key={row.refund_id}><div className="panel-heading"><h2>{row.payment_type === 'trip' ? `Trip ${row.booking_reference ?? ''}` : 'Subscription payment'}</h2><strong>{row.status.replaceAll('_', ' ')}</strong></div><p>{formatGhs(Number(row.amount_minor) / 100)} requested of {formatGhs(Number(row.original_amount_minor) / 100)} · {row.provider_domain} payment</p><p>{row.reason}</p><small className="muted">Ref {row.payment_reference} · {new Date(row.created_at).toLocaleString()}</small>{row.decision_note && <p className="muted">{row.decision_note}</p>}{row.status === 'requested' && <div className="button-row"><button className="button button-primary" onClick={() => void review(row, 'approved')}>Approve and process</button><button className="button button-secondary" onClick={() => void review(row, 'rejected')}>Decline</button></div>}{row.status === 'approved' || row.status === 'processing' ? <button className="button button-secondary" onClick={() => void retry(row)}>Check / retry provider status</button> : null}</article>)}</div>}
  </>
}

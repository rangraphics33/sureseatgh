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
    <PaymentLedger />
    <header className="page-title"><p className="eyebrow">ADMIN · FINANCE</p><h1>Refund requests</h1><p className="muted">Review passenger requests and track Paystack status.</p></header>
    {notice && <p className="auth-feedback" role="status">{notice}</p>}{error && <p className="auth-feedback auth-error" role="alert">{error}</p>}
    {loading ? <div className="panel"><p className="muted" role="status">Loading refund requests…</p></div> : rows.length === 0 ? <div className="panel"><h2>No refund requests</h2><p className="muted">New passenger refund requests will appear here.</p></div> : <div className="card-list">{rows.map((row) => <article className="panel" key={row.refund_id}><div className="panel-heading"><h2>{row.payment_type === 'trip' ? `Trip ${row.booking_reference ?? ''}` : 'Subscription payment'}</h2><strong>{row.status.replaceAll('_', ' ')}</strong></div><p>{formatGhs(Number(row.amount_minor) / 100)} requested of {formatGhs(Number(row.original_amount_minor) / 100)} · {row.provider_domain} payment</p><p>{row.reason}</p><small className="muted">Ref {row.payment_reference} · {new Date(row.created_at).toLocaleString()}</small>{row.decision_note && <p className="muted">{row.decision_note}</p>}{row.status === 'requested' && <div className="button-row"><button className="button button-primary" onClick={() => void review(row, 'approved')}>Approve and process</button><button className="button button-secondary" onClick={() => void review(row, 'rejected')}>Decline</button></div>}{row.status === 'approved' || row.status === 'processing' ? <button className="button button-secondary" onClick={() => void retry(row)}>Check / retry provider status</button> : null}</article>)}</div>}
  </>
}

interface Entry {reference:string; kind:string; state:string; channel:string|null; amount_minor:number; created_at:string; received_minor:number|null; received_currency:string|null; live_gross:number}
function PaymentLedger(){
  const [env,select]=useState('live'),[search,filter]=useState(''),[offset,page]=useState(0)
  const [rows,set]=useState<Entry[]|null>(null)
  const [message,notice]=useState('Loading…')
  useEffect(()=>{
    let active=true
    const timer=setTimeout(async()=>{
      const {data,error}=await getSupabaseClient().rpc('admin_transport_payments',{p_environment:env,p_search:search,p_offset:offset})
      if(active){ set(error?null:data as Entry[]); notice(error?'Payment report unavailable.':'') }
    },250)
    return ()=>{active=false;clearTimeout(timer)}
  },[env,search,offset])
  function reset(n=0){set(null);notice('Loading…');page(n)}
  return <section className="panel">
    <h2>Paystack transactions</h2>
    <div className="form-grid"><label>Environment<select value={env} onChange={e=>{select(e.target.value);reset()}}>{['live','test','unknown'].map(v=><option key={v}>{v}</option>)}</select></label>
    <label>Reference, status, type or channel<input value={search} onChange={e=>{filter(e.target.value);reset()}} /></label></div>
    <p role="status">{message || (!rows?.length?'No matching payments':env==='live'?'Verified gross before refunds · '+formatGhs(Number(rows[0].live_gross)/100):'Excluded from live revenue')}</p>
    {rows?.map(r=><article className="panel" key={r.reference}>
      <strong>{formatGhs(Number(r.amount_minor)/100)} · {r.kind} · {r.state.replaceAll('_',' ')}</strong>
      <p style={{overflowWrap:'anywhere'}}>{r.reference}</p>
      {r.received_minor != null && (r.received_currency !== 'GHS' || Number(r.received_minor)!==Number(r.amount_minor)) && <p>Provider reported {r.received_minor} minor units · {r.received_currency}</p>}
      <small>{r.channel ?? 'Channel unavailable'} · {new Date(r.created_at).toLocaleString()}</small>
    </article>)}
    <div className="button-row"><button className="button button-secondary" disabled={!offset} onClick={()=>reset(offset-30)}>Previous</button>
    <button className="button button-secondary" disabled={rows?.length!==30} onClick={()=>reset(offset+30)}>Next</button></div>
  </section>
}

import { useState as useCheckState } from 'react'
import { transportSubscriptionService } from '../../services/transportSubscriptions.ts'
import { transportPaymentService } from '../../services/transportPayments.ts'
function CheckPayment({reference,plan}:{reference:string;plan:boolean}) {
  const [label,set]=useCheckState('Check payment')
  return <button className="button button-secondary" onClick={async()=>{
    set('Checking…')
    try {
      const result=plan ? await transportSubscriptionService.verify(reference) : await transportPaymentService.verify({reference})
      const status=result?.status
      set(status==='succeeded'?'Verified · Refresh history':status==='failed'?'Payment failed':status==='review_required'||status==='succeeded_unapplied'?'Contact support · Do not repay':'Pending · Check again')
    } catch {set('Unable to verify · Check again')}
  }}>{label}</button>
}
import { useEffect, useState } from 'react'
import { CreditCard, RotateCcw } from 'lucide-react'
import { transportPaymentHistoryService } from '../../services/transportPaymentHistory.ts'
import type { PassengerPaymentHistoryItem } from '../../services/transportPaymentHistory.ts'
import { formatGhs } from '../../utils/pricing.ts'

export default function PassengerPaymentHistory() {
  const [items, setItems] = useState<PassengerPaymentHistoryItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [requestingId, setRequestingId] = useState('')
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let active = true
    void transportPaymentHistoryService.listMine().then((rows) => { if (active) { setItems(rows); setError('') } })
      .catch(() => { if (active) setError('We couldn’t load your payment history. Please try again.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [reload])
  function refresh() { setLoading(true); setError(''); setReload((value) => value + 1) }
  async function submitRefund(item: PassengerPaymentHistoryItem) {
    setError(''); setNotice('')
    const amountMinor = Math.round(Number(amount) * 100)
    if (!Number.isSafeInteger(amountMinor) || amountMinor < 1 || !reason.trim()) { setError('Enter a valid refund amount and reason.'); return }
    try {
      await transportPaymentHistoryService.requestRefund(item, amountMinor, reason.trim())
      setNotice('Refund request submitted for review.'); setRequestingId(''); setReason(''); setAmount(''); refresh()
    } catch { setError('We couldn’t submit the refund request. Confirm the payment is eligible and try again.') }
  }
  return <>
    <header className="page-title"><p className="eyebrow">PASSENGER · PAYMENTS</p><h1>Payment history</h1><p className="muted">Your trip and subscription transactions.</p></header>
    <div className="button-row"><button className="button button-secondary" onClick={refresh} disabled={loading}><RotateCcw size={16} />Refresh</button></div>
    {notice && <p className="auth-feedback" role="status">{notice}</p>}
    {error && !loading && <p className="auth-feedback auth-error" role="alert">{error}</p>}
    {loading ? <p className="muted" role="status">Loading payment history…</p> : error
      ? <div className="panel"><p className="auth-feedback auth-error" role="alert">{error}</p><button className="button button-secondary" onClick={refresh}>Try again</button></div>
      : items.length === 0 ? <div className="panel"><CreditCard /><h2>No payments yet</h2><p className="muted">Completed and pending trip or subscription payments will appear here.</p></div>
        : <div className="ledger">{items.map((item) => <article className="panel notification-card" key={item.payment_id}><span className="stat-icon"><CreditCard /></span><div><strong>{item.payment_type === 'trip' ? `Trip · ${item.booking_reference ?? 'Booking'}` : 'Subscription payment'}</strong><p>{formatGhs(Number(item.amount_minor) / 100)} · {item.payment_status.replaceAll('_', ' ')}</p>{item.refund_status&&<strong>Refund · {item.refund_status.replaceAll('_',' ')}</strong>}<details><summary>{new Date(item.created_at).toLocaleDateString('en-GB')} · View details</summary><small className="muted">{item.payment_status === 'succeeded' ? 'Receipt' : 'Reference'} · {item.payment_environment ?? 'Unverified environment'} · {item.payment_method ?? 'Paystack'} · {item.transaction_reference} {item.subscription_id && <> · Plan {item.subscription_id}</>} · {new Date(item.created_at).toLocaleString()}</small>{['initializing','checkout_ready'].includes(item.payment_status) && <CheckPayment reference={item.transaction_reference} plan={item.payment_type==='subscription'}/>}{item.refund_status && <small className="muted">Refund: {item.refund_status.replaceAll('_', ' ')}</small>}{item.payment_status === 'succeeded' && !item.refund_status && <div className="button-row"><button className="button button-secondary" onClick={() => { setRequestingId(requestingId === item.payment_id ? '' : item.payment_id); setAmount(String(Number(item.amount_minor) / 100)) }}>Request refund</button></div>}{requestingId === item.payment_id && <div className="form-grid"><label>Amount (GHS)<input type="number" min="0.01" step="0.01" max={Number(item.amount_minor) / 100} value={amount} onChange={(event) => setAmount(event.target.value)} /></label><label>Reason<textarea minLength={5} maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} /></label><button className="button button-primary" onClick={() => void submitRefund(item)}>Submit request</button></div>}</details></div></article>)}</div>}
  </>
}

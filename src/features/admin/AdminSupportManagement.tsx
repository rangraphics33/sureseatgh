import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Headphones, RefreshCw, Send } from 'lucide-react'
import { SectionSkeleton } from '../../components/Skeleton'
import {
  supportRequestService,
  type SupportRequestForStaff,
  type SupportRequestMessage,
  type SupportRequestSummary,
} from '../../services/supportRequests.ts'

const statuses: SupportRequestSummary['status'][] = ['open', 'in_progress', 'resolved', 'closed']

export default function AdminSupportManagement({ currentUserId }: { currentUserId: string }) {
  const [requests, setRequests] = useState<SupportRequestForStaff[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [messages, setMessages] = useState<SupportRequestMessage[]>([])
  const [messagesForRequest, setMessagesForRequest] = useState('')
  const [reply, setReply] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const rows = await supportRequestService.listForStaff()
      setRequests(rows)
      setSelectedId((current) => rows.some((row) => row.id === current) ? current : rows[0]?.id ?? '')
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Support requests could not be loaded.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    async function loadRequests() {
      await Promise.resolve()
      if (active) await refresh()
    }
    void loadRequests()
    return () => { active = false }
  }, [refresh])

  useEffect(() => {
    if (!selectedId) return
    let active = true
    void supportRequestService.listMessages(selectedId).then((rows) => {
      if (active) { setMessages(rows); setMessagesForRequest(selectedId) }
    }).catch((loadError: unknown) => {
      if (active) setError(loadError instanceof Error ? loadError.message : 'Support replies could not be loaded.')
    })
    return () => { active = false }
  }, [selectedId])

  const selected = requests.find((request) => request.id === selectedId)
  const visibleMessages = messagesForRequest === selectedId ? messages : []

  function chooseRequest(requestId: string) {
    setMessages([])
    setMessagesForRequest('')
    setSelectedId(requestId)
  }

  async function updateStatus(requestId: string, status: SupportRequestSummary['status']) {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await supportRequestService.changeStatus(requestId, status)
      await refresh()
      setNotice('Support request status updated.')
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Support request status could not be updated.')
    } finally {
      setSaving(false)
    }
  }

  async function sendReply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await supportRequestService.reply(selected.id, reply)
      setReply('')
      setMessages(await supportRequestService.listMessages(selected.id))
      await refresh()
      setNotice('Reply sent to the passenger.')
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Reply could not be sent.')
    } finally {
      setSaving(false)
    }
  }

  return <section className="admin-support-page">
    <div className="page-title"><div><p className="eyebrow">ADMIN · SUPPORT</p><h1>Support requests</h1><p className="muted">Review passenger requests, reply, and update case status.</p></div><button className="button button-secondary" type="button" disabled={loading} onClick={() => void refresh()}><RefreshCw size={16} />Refresh</button></div>
    {error && <p className="fleet-feedback fleet-error" role="alert">{error}</p>}
    {notice && <p className="fleet-feedback fleet-success" role="status">{notice}</p>}
    {loading && !requests.length ? <SectionSkeleton variant="table" /> : requests.length ? <div className="admin-support-layout">
      <div className="card-list admin-support-list">{requests.map((request) => <button className={`panel admin-support-item ${request.id === selectedId ? 'is-selected' : ''}`} type="button" key={request.id} onClick={() => chooseRequest(request.id)}><span><Headphones size={18} />{request.topic}</span><small>SUP-{request.id.slice(0, 8).toUpperCase()} · {new Date(request.createdAt).toLocaleString()}</small><strong>{request.status.replaceAll('_', ' ')}</strong></button>)}</div>
      {selected ? <article className="panel admin-support-detail"><div className="panel-heading"><div><h2>{selected.topic}</h2><p className="muted">SUP-{selected.id.slice(0, 8).toUpperCase()} · {selected.replyEmail ?? 'No reply email supplied'}</p></div><label className="field">Status<select disabled={saving} value={selected.status} onChange={(event) => void updateStatus(selected.id, event.target.value as SupportRequestSummary['status'])}>{statuses.map((status) => <option value={status} key={status}>{status.replaceAll('_', ' ')}</option>)}</select></label></div>
        <p className="support-request-message">{selected.message}</p>
        <div className="support-conversation" aria-label="Support conversation">{visibleMessages.map((item) => <article className={`support-message ${item.authorUserId === currentUserId ? 'from-support' : ''}`} key={item.id}><small>{item.authorUserId === currentUserId ? 'You · support' : 'Passenger'} · {new Date(item.createdAt).toLocaleString()}</small><p>{item.message}</p></article>)}</div>
        {selected.status !== 'closed' && <form className="inline-form" onSubmit={(event) => void sendReply(event)}><label className="field">Reply to passenger<textarea value={reply} onChange={(event) => setReply(event.target.value)} minLength={1} maxLength={5000} required rows={3} /></label><button className="button button-primary" type="submit" disabled={saving}><Send size={16} />{saving ? 'Sending…' : 'Send reply'}</button></form>}
      </article> : <div className="panel"><p className="muted">Select a request to review it.</p></div>}
    </div> : <div className="panel"><p className="muted">No support requests yet.</p></div>}
  </section>
}

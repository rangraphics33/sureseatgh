import {useState,useEffect,useRef,useCallback} from 'react'
import {getSupabaseClient} from './services/supabaseClient.ts'
import {type Scope,type Run,type WorkData,type Pass,type Entry,timeLabel,stopLabel,tripLine,runStep,stepLabel,canSchedule,workError} from './workTypes.ts'
import {Roster} from './Roster.tsx'
import {download} from './download.ts'

type Args=Record<string,unknown>
type Command=(operation:string,values?:Args)=>Promise<string>
function Fields({names,title,submit,options={},disabled=false}:{names:string;title:string;submit:(a:Record<string,string>)=>void;options?:Record<string,Entry[]>;disabled?:boolean}){
 const labels:Record<string,string>={limit:'Employee limit',cutoff:'Cutoff in minutes',staff:'Staff ID',code:'Company invitation code',email:'Work email',employees:'Estimated staff count',terms:'Billing and service terms',amount:'Contract value (GHS)',stops:'Stop indices, separated by commas',leaves:'Departure (GMT)',arrives:'Arrival (GMT)',days:'Days (1 Monday to 7 Sunday, comma separated)',verified:'Verified company (type yes)',requirements:'Additional requirements',payment:'Amount received (GHS)',otp:'Six-digit email code'}
 return <form onSubmit={e=>{e.preventDefault();submit(Object.fromEntries(new FormData(e.currentTarget)) as Record<string,string>)}}>
 {names.split(' ').map(name=><label key={name}>{labels[name]??name[0].toUpperCase()+name.slice(1)}
 {options[name]?<select name={name} required><option value="">Choose…</option>{options[name].map(v=><option value={v.id} key={v.id}>{v.name} {v.stops}</option>)}</select>:
 <input name={name} required={name!=='requirements'} maxLength={name==='otp'?6:250} autoComplete={name==='otp'?'one-time-code':'off'} inputMode={name==='otp'?'numeric':undefined} type={name==='email'?'email':['starts','ends','due'].includes(name)?'date':['leaves','arrives'].includes(name)?'datetime-local':['limit','amount','total','payment','employees','cutoff','capacity'].includes(name)?'number':'text'} step={['amount','total','payment'].includes(name)?'0.01':undefined}/>}</label>)}
 <button className="button button-primary" disabled={disabled}>{title}</button></form>
}
export function CorporateServices(){
 const [feedback,set]=useState('')
 async function enquire(details:Args){
 set('Sending…')
 try{const {error}=await getSupabaseClient().rpc('work_enquiry',{details});if(error)throw error;set('Thank you. Your enquiry has been received.')}catch{set('Check the company details and try again.')}
 }
 return <main className="work-public"><header><a href="/">SureSeat Ghana</a><h1>Staff transport built around your shifts.</h1><p>Discuss pickup points, return journeys, vehicle capacity and a contract tailored to your team.</p><a href="/workspace">Company administrator sign in →</a></header>
 <section className="work-panel"><h2>Request a quotation</h2><p>Share your requirements. We’ll review your routes before setting up any transport.</p>
 {!feedback.startsWith('Thank')&&<Fields title="Send enquiry" names="company contact email phone office employees areas routes weekdays shifts starts requirements" submit={enquire} disabled={feedback==='Sending…'}/>}<p role="status">{feedback}</p></section></main>
}
export function ManagerLink(){
 const [allowed,set]=useState(false)
 useEffect(()=>{let active=true;void getSupabaseClient().rpc('work_view',{scope:'manage'}).then(({data})=>{if(active)set(!!data?.root||!!data?.companies?.length)});return()=>{active=false}},[])
 return allowed?<a href="/company" className="button button-secondary">Open Company Management</a>:null
}
export function WorkPortal({scope}:{scope:Scope}){
 const [company,select]=useState(''),[info,show]=useState<WorkData>(),[message,say]=useState(''),[busy,wait]=useState(false)
 const lock=useRef(false),seq=useRef(0)
 const refresh=useCallback(async()=>{
 const key=++seq.current
 try{const {data,error}=await getSupabaseClient().rpc('work_view',{scope,company:company||null})
 if(error)throw error
 if(key===seq.current)show(data)}catch{if(key===seq.current){show(undefined);say('Unable to load work travel. Check your connection and permissions.')}}
 },[company,scope])
 useEffect(()=>{const cancel=()=>{seq.current++};const start=setTimeout(()=>void refresh(),0);const timer=setInterval(()=>{if(!document.hidden)void refresh()},20000);window.addEventListener('focus',refresh);return()=>{cancel();clearTimeout(start);clearInterval(timer);window.removeEventListener('focus',refresh)}},[refresh])
 const act:Command=async(op,args={})=>{
 if(lock.current)return ''
 lock.current=true;wait(true);say('')
 try{const client=getSupabaseClient()
 if(op==='send'){
 const {error}=await client.functions.invoke('work-email-code',{body:args});if(error)throw error
 say('If eligible, check your registered work inbox. The code expires in ten minutes.');return 'sent'}
 const {data,error}=op==='claim'?await client.rpc('work_claim',{otp:args.otp}):await client.rpc('work_action',{op,args:{...args,org:company||undefined}})
 if(error)throw error
 if(op==='ticket'||op==='verify')return data
 const note=op==='claim'?data?'Company linked':'Invalid or expired code. Contact your company if your details changed.':op==='rotate'?'Copy this code now · '+data:data
 say(note);await refresh();return note
 }catch(e){say(workError(e));return ''}finally{wait(false);lock.current=false}
 }
 return <section className="work-panel" aria-busy={busy}>
 <div className="line"><h2>{scope==='manage'?'Company management':scope==='driver'?'Corporate assignments':'My Work Commute'}</h2><button className="button button-secondary" onClick={()=>void refresh()}>Refresh</button></div>
 {message&&<p role="status" className="work-feedback">{message}</p>}
 {info&&<fieldset disabled={busy} style={{border:0,padding:0,minWidth:0}}>
 {scope==='passenger'&&<details><summary>Join Your Company</summary><Fields names="code staff email" title="Send code to work email" submit={a=>void act('send',a)}/><Fields names="otp" title="Verify and join" submit={a=>void act('claim',a)}/><p>For a missing invitation or changed contact, ask your company administrator to review your roster entry.</p><ReviewRequest/></details>}
 {scope==='manage'&&<Management key={company} info={info} org={company} select={id=>{seq.current++;show(undefined);say('');select(id)}} act={act}/>}
 {!info.runs?.length&&scope!=='manage'&&<p>{scope==='driver'?'No assigned company departures.':'No work departures yet. Personal booking stays available.'}</p>}
 {info.runs?.map(run=><Journey key={run.id} run={run} scope={scope} act={act} info={info}/>)}
 </fieldset>}
 </section>
}
function Management({info,org,select,act}:{info:WorkData;org:string;select:(s:string)=>void;act:Command}){
 const [selected,choose]=useState<string[]>([])
 const [search,filter]=useState('')
 const staff=info.staff??[],trips=(info.runs??[]).flatMap(r=>r.trips??[])
 return <>
 {info.root&&<details><summary>SureSeat administration · {info.enquiries?.length??0} enquiries</summary>
 {info.enquiries?.map((e,i)=><details key={i}><summary>{e.company}</summary>{Object.entries(e).map(([k,v])=><p key={k}>{k} · {v}</p>)}</details>)}
 <Fields names="name contact office verified" title="Create verified company" submit={a=>void act('organization',a)}/></details>}
 <label>Company<select value={org} onChange={e=>select(e.target.value)}><option value="">Select company</option>{info.companies?.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
 {org&&<>
 <div className="line"><strong>{staff.filter(s=>s.enabled).length} eligible</strong><span>{staff.filter(s=>s.linked).length} linked</span><span>{trips.filter(t=>t.boarded).length} boarded</span><span>{trips.filter(t=>t.state==='absent').length} absent</span></div>
 <ReviewQueue org={org}/><details><summary>Employees and departments</summary>
 <Roster staff={staff} act={act}/>
 {selected.length>0&&<button className="button button-secondary" onClick={async()=>{if(confirm('Suspend '+selected.length+' memberships and skip future reservations?')){await act('bulk_disable',{ids:selected});choose([])}}}>Suspend selected ({selected.length})</button>}
 <input placeholder="Find staff or department" aria-label="Search roster" value={search} onChange={e=>filter(e.target.value)}/>
 {staff.filter(s=>[s.staff_id,s.name,s.department,s.email].join(' ').toLowerCase().includes(search.toLowerCase())).map(s=><div className="line" key={s.id}>{s.enabled&&<input type="checkbox" style={{width:22}} aria-label={'Select '+s.name} checked={selected.includes(s.id)} onChange={e=>choose(e.target.checked?[...selected,s.id]:selected.filter(id=>id!==s.id))}/>}<span>{s.staff_id} · {s.name} · {s.department}<br/>{s.email} · {s.linked?'Linked':'Unclaimed'}</span><button className="button button-secondary" onClick={()=>void act(s.enabled?'disable':'enable',{id:s.id})}>{s.enabled?'Suspend':'Reactivate'}</button></div>)}</details>
 <details><summary>Company invitation</summary><p>Rotating replaces the old code. New codes last 30 days. Share only with employees.</p>
 {info.companies?.filter(o=>o.id===org).map(o=><p key={o.id}>{o.expires?'Expires '+new Date(o.expires).toLocaleDateString():'Inactive'} · {o.uses} claims</p>)}
 <button className="button button-primary" onClick={()=>void act('rotate')}>Rotate code</button> <button className="button button-secondary" onClick={()=>void act('revoke')}>Revoke</button></details>
 <details><summary>Contracts and billing</summary>
 {info.root&&<Fields names="package starts ends limit cutoff amount terms" title="Create draft" submit={a=>void act('contract',a)}/>}
 {info.contracts?.map(c=><div key={c.id}><h3>{c.package} · {c.status}</h3><p>{c.starts} – {c.ends} · {c.employee_limit} employees · GHS {c.amount}</p><p>{c.terms}</p>
 {info.root&&c.status!=='ended'&&<>{['activate','suspend','end'].map(op=><button key={op} className="button button-secondary" onClick={()=>{if(confirm(op+' contract?'))void act(op,{id:c.id})}}>{op}</button>)}<Fields names="reference period due total" title="Record invoice" submit={a=>void act('invoice',{id:c.id,...a})}/></>}</div>)}
 {info.invoices?.map(i=><div key={i.id}><strong>{i.reference} · {i.period}</strong><p>GHS {i.paid} paid · {(i.total-i.paid).toFixed(2)} outstanding · due {i.due}</p>{info.root&&i.total>i.paid&&<Fields names="payment" title="Record received payment" submit={a=>{if(confirm('Record a received payment of GHS '+a.payment+'?'))void act('settle',{id:i.id,...a})}}/>}</div>)}</details>
 {info.root&&<details><summary>Administrators and dispatch</summary>
 <details><summary>Resolve missed personal drop-off</summary>
 <Fields names="booking reason" title="Record verified drop-off" submit={async a=>{
 if(!confirm('Record an administrator exception for this passenger?'))return
 const {error}=await getSupabaseClient().rpc('resolve_missed_dropoff',{bid:a.booking,reason:a.reason})
 alert(error?'Check the active booking and provide detailed evidence.':'Drop-off recorded.')
 }}/></details>
 <Fields names="email" title="Authorize manager" submit={a=>void act('manager',a)}/><Fields names="email" title="Remove manager" submit={a=>void act('remove_manager',a)}/>
 <Fields names="route stops direction driver vehicle capacity leaves arrives" title="Schedule company departure" options={{route:info.routes??[],driver:info.drivers??[],vehicle:info.vehicles??[],direction:['outbound','return'].map(id=>({id,name:id}))}} submit={a=>void act('dispatch',a)}/></details>}
 {info.root&&<details><summary>Recent corporate activity</summary>{info.events?.map((e,i)=><p key={i}>{new Date(e.created_at).toLocaleString()} · {e.action} · {e.subject} {e.note}</p>)}</details>}
 <p>Transportation attendance records rides only. It does not establish workplace attendance.</p>
 <button className="button button-secondary" onClick={()=>download('attendance',[['Departure','Route','Employee','Department','Pickup','Drop-off','Status','Boarded','Completed'],...(info.runs??[]).flatMap(r=>(r.trips??[]).map(t=>[r.leaves,r.name,t.name,t.department??'',stopLabel(r,t.pickup),stopLabel(r,t.dropoff),t.state,t.boarded,t.completed]))])}>Download attendance</button>
 </>}
 </>
}
function Journey({run:r,scope,act,info}:{run:Run;scope:Scope;act:Command;info:WorkData}){
 const mine=r.trips?.[0], driver=scope==='driver',passenger=scope==='passenger'
 const [pin,setPin]=useState(''),[checked,check]=useState(''),[ticket,setTicket]=useState<{pass:Pass;svg:string}>()
 const modal=useRef<HTMLDialogElement>(null)
 useEffect(()=>{
 if(!ticket)return
 modal.current?.showModal()
 const close=()=>setTicket(undefined)
 const timer=setTimeout(close,30000)
 document.addEventListener('visibilitychange',close)
 return()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',close)}
 },[ticket])
 async function pass(){
 const payload=await act('ticket',{run:r.id})
 if(!payload)return
 const credential:Pass=JSON.parse(payload)
 const {default:qr}=await import('qrcode')
 const svg=await qr.toString(credential.qr,{type:'svg',width:300,margin:4,errorCorrectionLevel:'M',color:{dark:'#002820',light:'#ffffff'}})
 setTicket({pass:credential,svg:'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg)})
 }
 const options=r.stops.map(x=>({id:String(x.id),name:x.name}))
 const step=runStep(r)
 const trips=[...(r.trips??[])].sort((a,b)=>r.stops.findIndex(s=>s.id===(r.status==='in_progress'?a.dropoff:a.pickup))-r.stops.findIndex(s=>s.id===(r.status==='in_progress'?b.dropoff:b.pickup)))
 return <details><summary>{r.name} · {r.direction} · {timeLabel(r)} · {passenger&&mine?mine.state:r.status.replace('_',' ')}</summary>
 <p>{r.company} · {r.driver} · {r.vehicle}</p><p>{r.stops.map(s=>s.name).join(' → ')}</p>
 <small>{r.remaining} remaining of {r.capacity} · {r.cutoff} min scheduling cutoff</small>
 {passenger&&<>
 {mine&&<p>{tripLine(r,mine)} · {mine.state}</p>}
 {canSchedule(r)&&<><Fields names="pickup dropoff" options={{pickup:options,dropoff:options}} title={mine?.state==='reserved'?'Change stops':'Reserve commute'} submit={a=>void act('reserve',{run:r.id,...a})}/>
 <details><summary>Repeat weekly</summary><p>Same direction, route and departure time. Existing skips stay in place.</p><Fields names="pickup dropoff days" options={{pickup:options,dropoff:options}} title="Set weekly commute" submit={a=>void act('weekly',{run:r.id,...a})}/><button className="button button-secondary" onClick={()=>void act('stop_week',{run:r.id})}>Stop repeating</button></details>
 {mine?.state==='reserved'&&<button className="button button-secondary" onClick={()=>void act('skip',{run:r.id})}>Skip this departure</button>}</>}
 {mine?.state==='reserved'&&['scheduled','accepted','boarding'].includes(r.status)&&<><button className="button button-primary" onClick={()=>void pass()}>View boarding ticket</button>
 {ticket&&<dialog className="pass-sheet" ref={modal} onClose={()=>setTicket(undefined)}><header>SureSeat · Covered by your company<h2>{tripLine(r,mine)}</h2>{timeLabel(r)}</header><main><strong>{ticket.pass.name}</strong><p>{r.name} · {r.vehicle}</p><img src={ticket.svg} alt="Company boarding QR"/><div>{ticket.pass.code.split('').map((d,i)=><code key={i}>{d}</code>)}</div><p>{ticket.pass.reference}</p><button className="button button-primary" onClick={()=>setTicket(undefined)}>Close</button></main></dialog>}</>}
 {mine?.state==='boarded'&&r.status==='in_progress'&&<button className="button button-primary" onClick={()=>{if(confirm('Have you reached your drop-off?'))void act('end_trip',{run:r.id})}}>End Trip</button>}
 </>}
 {driver&&<><p>Operate only when safely parked.</p>
 {step&&<button className="button button-secondary" onClick={()=>{if(confirm(stepLabel[step]+'?'+(step==='start'?' Remaining reservations will be recorded as absent.':'')))void act(step,{run:r.id})}}>{stepLabel[step]}</button>}
 {r.status==='boarding'&&<><label>Four-digit code or QR scanner input<input value={pin} onChange={e=>{setPin(e.target.value);check('')}}/></label>
 <button className="button button-primary" onClick={async()=>check(await act('verify',{run:r.id,token:pin}))}>Check ticket</button>
 <p role="status">{checked}</p>{checked.startsWith('Ready')&&<button className="button button-primary" onClick={async()=>{await act('board',{run:r.id,token:pin,id:checked.split(' · ').at(-1)});check('');setPin('')}}>Confirm boarding</button>}</>}</>}
 {!passenger&&<><p>{trips.filter(t=>t.state==='requested').length} awaiting drop-off · {trips.filter(t=>t.state==='boarded').length} travelling</p>
 {trips.map(t=><div className="line" key={t.id}><strong>{t.name}</strong><span>{tripLine(r,t)} · {t.state}</span>
 {driver&&t.state==='requested'&&<button className="button button-primary" onClick={()=>void act('drop',{run:r.id,id:t.id})}>Confirm drop-off</button>}
 {scope==='manage'&&info.root&&t.state==='boarded'&&<Fields names="reason" title="Record exception" submit={a=>void act('override',{id:t.id,...a})}/>}</div>)}</>}
 {scope==='manage'&&info.root&&['scheduled','accepted'].includes(r.status)&&<Fields names="driver vehicle" options={{driver:info.drivers??[],vehicle:info.vehicles??[]}} title="Reassign" submit={a=>void act('reassign',{id:r.id,...a})}/>}
 </details>
}

function ReviewQueue({org}:{org:string}){
 const [rows,setRows]=useState<{id:string;staff:string;opened:string;reason:string}[]>([])
 const [error,say]=useState('')
 const load=useCallback(async(args?:Record<string,string>)=>{
 try{
 const {data,error}=await getSupabaseClient().rpc('work_review',{op:args?'resolve':'list',details:{org,...args}})
 if(error)throw error
 setRows(data);say(args?'Resolution recorded. Employee verification still requires a fresh code.':'')
 }catch{say('Unable to update the queue. Check your access and the unclaimed roster record.')}
 },[org])
 useEffect(()=>{const timer=setTimeout(()=>void load(),0);return()=>clearTimeout(timer)},[load])
 return <details><summary>Verification exceptions · {rows.length}</summary>
 <button className="button button-secondary" onClick={()=>void load()}>Refresh queue</button>
 {rows.map(r=><div key={r.id}><p>{r.staff} · {r.reason}</p><small>Verify with your official staff directory. Only correct an unclaimed email. Leave blank to close without changing it.</small>
 <form onSubmit={e=>{e.preventDefault();const values=Object.fromEntries(new FormData(e.currentTarget)) as Record<string,string>;void load({id:r.id,...values})}}>
 <label>Resolution<input name="reason" required minLength={10}/></label><label>Verified replacement email<input name="email" type="email"/></label>
 <button className="button button-secondary">Resolve</button></form></div>)}
 {error&&<p role="status">{error}</p>}</details>
}
function ReviewRequest(){
 const [notice,say]=useState('')
 async function send(details:Args){
 try{const {error}=await getSupabaseClient().rpc('work_review',{op:'request',details})
 if(error)throw error
 say('If the invitation is valid your company can review this request.')}
 catch{say('Check the invitation and enter a reason of at least five characters.')}
 }
 return <details><summary>Request a roster review</summary><Fields names="code staff reason" title="Submit for review" submit={send}/>{notice&&<p role="status">{notice}</p>}</details>
}

import {ManagerLink} from '../../WorkPortal.tsx'
import {useState,useEffect} from 'react'
import {getSupabaseClient} from '../../services/supabaseClient.ts'
import {ghPhone,splitName} from '../../services/contact.ts'
import {useAuth} from './authContext.ts'

export function Enrollment(){
 const {snapshot,signOut}=useAuth()
 const [first,setFirst]=useState(splitName(snapshot?.profile.full_name)[0])
 const [last,setLast]=useState(splitName(snapshot?.profile.full_name)[1])
 const [phone,setPhone]=useState(snapshot?.profile.phone??'')
 const [busy,setBusy]=useState(false)
 const [error,show]=useState('')
 if(!snapshot)return null
 const driver=snapshot.roles.includes('driver')||snapshot.driverApplicationStatus||snapshot.profile.driver_started_at
 const passenger=snapshot.roles.includes('passenger')
 async function save(service:string){
  if(busy)return
  if(!first.trim()||!last.trim()||!ghPhone(phone))return show('Enter both names and a Ghana phone number such as 024 123 4567.')
  setBusy(true)
  try{
   const {error}=await getSupabaseClient().rpc('enroll_transport',{p_service:service,p_first:first.trim(),p_last:last.trim(),p_phone:ghPhone(phone)})
   if(error)throw error
   window.location.replace(service==='driver'?'/driver-application':service==='passenger'?'/passenger/home':'/workspace')
  }catch{show('Check your details and sign in again before changing your phone.');setBusy(false)}
 }
 return <main className="auth-page"><section className="auth-card auth-form">
 <p className="eyebrow">SURESEAT GHANA</p><ManagerLink/><h1>Complete your profile</h1><p>{snapshot.user.email}</p>
 <label>First name<input autoComplete="given-name" value={first} onChange={e=>setFirst(e.target.value)}/></label>
 <label>Last name<input autoComplete="family-name" value={last} onChange={e=>setLast(e.target.value)}/></label>
 <label>Ghana phone (+233)<input type="tel" autoComplete="tel" value={phone} onChange={e=>setPhone(e.target.value)}/></label>
 <small>{snapshot.user.phone_confirmed_at && snapshot.user.phone===ghPhone(phone).slice(1)?'Phone verified':'Phone not verified'}</small>
 {!passenger&&<p>Activate passenger access to book personal rides and join a company commute. Your current services stay available.</p>}
 {!driver&&<p>Drivers submit a licence, vehicle and route details for approval. Starting an application keeps your passenger account.</p>}
 {error&&<p role="alert">{error}</p>}
 {(driver||passenger)&&<button className="button button-primary" disabled={busy} onClick={()=>void save('profile')}>Save profile</button>}
 {!passenger&&<button className="button button-primary" disabled={busy} onClick={()=>void save('passenger')}>Activate Passenger Access</button>}
 {!driver&&<button className="button button-secondary" disabled={busy} onClick={()=>void save('driver')}>Become a Driver</button>}
 <button className="text-button" onClick={()=>void signOut()}>Sign out</button></section></main>
}

export function VerifyEmail({email,back}:{email:string;back:()=>void}){
 const [token,code]=useState('')
 const [seconds,count]=useState(60)
 const [message,show]=useState('')
 const [busy,wait]=useState(false)
 useEffect(()=>{if(!seconds)return;const t=setTimeout(()=>count(seconds-1),1000);return ()=>clearTimeout(t)},[seconds])
 async function submit(resend:boolean){
  if(busy || (resend&&seconds))return
  wait(true)
  try{
   const auth=getSupabaseClient().auth
   if(resend){
    count(60);code('')
    const {error}=await auth.resend({type:'signup',email,options:{emailRedirectTo:location.origin+'/auth/callback'}})
    show(error?'Wait a moment before trying again.':'Check your inbox for the new code.')
   }else{
    const {error}=await auth.verifyOtp({type:'email',email,token})
    if(error)return show('Invalid or expired code. Try again or request a new code.')
    show('Email verified. Opening SureSeat…')
    window.location.replace('/workspace')
   }
  }catch{show('Check your connection and try again.')}finally{wait(false)}
 }
 return <main className="auth-page"><section className="auth-card"><h1>Verify your email</h1>
 <p>Use the code or verification link sent to {email.replace(/^(.).*@/,'$1***@')}.</p>
 <form className="auth-form" onSubmit={e=>{e.preventDefault();void submit(false)}}>
 <label>Six-digit code<input autoComplete="one-time-code" inputMode="numeric" style={{letterSpacing:8,fontSize:24}} value={token} onChange={e=>code(e.target.value.replace(/\D/g,'').slice(0,6))}/></label>
 <p role="status">{message}</p><button className="button button-primary" disabled={busy||token.length!==6}>Verify email</button>
 <button type="button" className="text-button" disabled={busy||!!seconds} onClick={()=>void submit(true)}>{seconds?'Resend in '+seconds+'s':'Resend code'}</button>
 <button type="button" className="text-button" disabled={busy} onClick={back}>Change email</button>
 </form></section></main>
}
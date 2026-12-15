import {getServiceClient,corsHeaders,jsonResponse} from '../_shared/paystack.ts'
// No service role, contact address, challenge or success oracle is returned to clients.
Deno.serve(async req=>{
 if(req.method==='OPTIONS')return new Response('ok',{headers:corsHeaders})
 if(req.method!=='POST')return jsonResponse(405,{error:'POST required'})
 const generic=()=>jsonResponse(200,{message:'If eligible, check your registered work inbox.'})
 try{
 const service=getServiceClient()
 const {data:{user}}=await service.auth.getUser((req.headers.get('authorization')??'').replace(/^Bearer /i,''))
 if(!user?.email_confirmed_at)return jsonResponse(401,{error:'Sign in again'})
 const key=Deno.env.get('RESEND_API_KEY'),from=Deno.env.get('WORK_FROM_EMAIL')
 if(!key||!from)return jsonResponse(503,{error:'Email unavailable'})
 const {code,staff,email}=await req.json()
 if(![code,staff,email].every(v=>typeof v==='string'&&v.length>0&&v.length<255))return generic()
 let random=crypto.getRandomValues(new Uint32Array(1))[0]
 while(random>=4294000000)random=crypto.getRandomValues(new Uint32Array(1))[0]
 const otp=String(random%1000000).padStart(6,'0')
 const {data:recipient,error}=await service.rpc('work_challenge',{person_id:user.id,code,staff_code:staff,address:email,otp})
 if(error)return jsonResponse(503,{error:'Verification temporarily unavailable'})
 if(recipient){
 const send=fetch('https://api.resend.com/emails',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
 headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
 body:JSON.stringify({from,to:[recipient],subject:'SureSeat work commute verification',text:'Enter '+otp+' in SureSeat within ten minutes. Never share this code. Ignore this message if you did not request it.'})})
 .then(r=>{if(!r.ok)console.warn('Company verification delivery failed')}).catch(()=>console.warn('Company verification transport unavailable'))
 EdgeRuntime.waitUntil(send)
 }
 return generic()
 }catch{return jsonResponse(503,{error:'Verification temporarily unavailable'})}
})

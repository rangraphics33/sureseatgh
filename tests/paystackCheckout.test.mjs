import { paymentReturn } from '../src/services/paymentReturn.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { createHmac, randomBytes } from 'node:crypto'

const read = name => readFileSync(new URL('../supabase/functions/'+name+'.ts',import.meta.url),'utf8').replace(/^import .*$/gm,'')
const shared = read('_shared/paystack').replaceAll('export ','')
const id = '00000000-0000-0000-0000-000000000001'
const env = {
  SUPABASE_URL:'https://fixture.supabase.co', SUPABASE_SERVICE_ROLE_KEY:'fixture', SUPABASE_ANON_KEY:'fixture',
  PAYSTACK_MODE:'test', PAYSTACK_SECRET_KEY:['sk','test',randomBytes(20).toString('hex')].join('_'),
  APP_BASE_URL:'http://localhost:5173'
}
function run(name, service, fetch, overrides={}) {
  let handler
  const Deno={env:{get:k=>({...env,...overrides})[k]},serve:fn=>{handler=fn}}
  const source=stripTypeScriptTypes(shared+'\n'+read(name+'/index'))
  new Function('Deno','fetch','createClient',source)(Deno,fetch,()=>service)
  return async(body,headers={})=>handler(new Request('https://example.invalid',{method:'POST',headers:{authorization:'Bearer fixture',...headers},body:JSON.stringify(body)}))
}
for(const sub of [false,true]) for(const platform of ['web','mobile']) test((sub?'subscription':'trip')+' '+platform+' checkout and reconciliation',async()=>{
  const suffix=sub?'transport-subscription-payment':'transport-payment'
  const body={platform,[sub?'subscriptionId':'bookingId']:id,amount:1}
  let reference, charges=0, applied=0, channel, status='pending',domain='test'
  const service={
    auth:{getUser:()=>({data:{user:{id,email:'a@example.invalid'}}})},
    from(){return this},select(){return this},eq(){return this},
    maybeSingle(){return {data:{provider_reference:reference,payment_environment:'test',status:'checkout_ready'}}},
    update(data){channel=data.payment_method;return this},
    rpc(name,args){
      if(name==='transport_payment_environment')return {data:'test'}
      if(name.startsWith('reserve_')){
        reference??=args.p_provider_reference
        return {data:{provider_reference:reference,amount_minor:3500,currency:'GHS'}}
      }
      if(name.startsWith('confirm_')){
        assert.equal(args.p_amount_minor,3500)
        assert.equal(args.p_provider_says_success,true)
        applied++
        return {data:{payment_status:'succeeded'}}
      }
      return {}
    }
  }
  const method=sub?'mobile_money':'card'
  const fetch=async(url,options)=>{
    if(url.endsWith('/initialize')){
      charges++
      const payload=JSON.parse(options.body)
      assert.equal(payload.amount,'3500')
      assert.equal(payload.currency,'GHS')
      assert.equal(payload.callback_url,platform==='mobile'
        ? env.SUPABASE_URL+'/functions/v1/verify-transport-payment?payment=mobile-return'+(sub?'-plan':'')
        : env.APP_BASE_URL+(sub?'/passenger/my-subscription?subscription_payment=return':'/passenger/my-trips?payment=return'))
      return Response.json({status:true,data:{reference,authorization_url:'https://checkout.paystack.com/fixture'}})
    }
    return Response.json({status:true,data:{id:123,reference,domain,amount:3500,currency:'GHS',status,channel:method}})
  }
  const start=run('initialize-'+suffix,service,fetch,{PAYSTACK_INITIATION_ENABLED:'true'})
  const verify=run('verify-'+suffix,service,fetch)
  assert.equal((await run('initialize-'+suffix,service,fetch)(body)).status,503)
  assert.equal((await run('verify-'+suffix,service,fetch,{PAYSTACK_MODE:'live'})(body)).status,503)
  assert.equal((await start({...body,mode:'live'})).status,400)
  assert.equal(charges,0)
  assert.equal((await start(body)).status,200)
  assert.equal((await (await start(body)).json()).status,'pending')
  assert.equal(charges,1)
  assert.equal((await (await verify(body)).json()).status,'pending')
  status='success'; domain='live'
  assert.equal((await verify(body)).status,503)
  assert.equal(applied,0)
  domain='test'
  assert.equal((await (await verify(body)).json()).status,'succeeded')
  assert.equal(channel,method)
  const hook=run('paystack-transport-webhook',service,fetch)
  const event={event:'charge.success',data:{reference}}
  const sign=(key,body)=>createHmac('sha512',key).update(body).digest('hex')
  const legacy={'x-paystack-signature':sign(env.PAYSTACK_SECRET_KEY,JSON.stringify(event))}
  assert.equal((await hook(event,{})).status,401)
  assert.equal((await hook(event,{...legacy,'paystack-signature':'invalid'})).status,401)
  assert.equal((await hook(event,legacy)).status,200)
  const secret='whsec_'+randomBytes(16).toString('hex'),t=Math.floor(Date.now()/1000)
  const current=run('paystack-transport-webhook',service,fetch,{PAYSTACK_WEBHOOK_SECRET:secret})
  const header={'paystack-signature':'t='+t+',v1=key:'+sign(secret,t+'.'+JSON.stringify(event))}
  assert.equal((await current(event,header)).status,200)
  assert.equal((await current({...event,event:'other'},header)).status,401)
  const signedEvent=(body,time=t)=>({'paystack-signature':'t='+time+',v1=key:'+sign(secret,time+'.'+JSON.stringify(body))})
  const ping={event:'ping'}
  assert.equal((await current(ping,signedEvent(ping))).status,200)
  assert.equal((await current(ping,signedEvent(ping,t-600))).status,401)
  const missing={event:'charge.success'}
  assert.equal((await current(missing,signedEvent(missing))).status,400)
  assert.equal((await current(null,signedEvent(null))).status,400)
  assert.equal((await current(event,{...legacy,'paystack-signature':'bad'})).status,401)
  const paused=run('paystack-transport-webhook',{...service,rpc:()=>({data:'disabled'})},fetch)
  assert.equal((await paused(event,legacy)).status,503)
  assert.equal(applied,3)
  const callback = run('verify-transport-payment',service,fetch)
  assert.equal((await callback({reference,mode:'live'})).status,400)
})

test('website callback selects exactly one verifier and handles dashboard fallback',()=>{
  for(const base of ['https://sureseat.netlify.app','http://localhost:5173']){
    const trip=base+'/passenger/my-trips?payment=return'
    const plan=base+'/passenger/my-subscription?subscription_payment=return'
    const ref='SS-live-'+id, subscription='SS-SUB-live-'+id
    assert.equal(paymentReturn(new URL(trip+'&reference='+ref)).kind,'trip')
    assert.equal(paymentReturn(new URL(plan+'&trxref='+subscription)).kind,'subscription')
    const fallback=paymentReturn(new URL(trip+'&reference='+subscription))
    assert.equal(fallback.kind,'redirect')
    assert.equal(paymentReturn(new URL(fallback.path,base)).kind,'subscription')
    assert.equal(paymentReturn(new URL(trip+'&reference='+ref+'&trxref='+subscription)).kind,'invalid')
    assert.equal(paymentReturn(new URL(trip)).kind,'invalid')
    assert.equal(paymentReturn(new URL(base+'/?reference='+ref)),null)
  }
})
for(const sub of [true,false]) test('production callback for '+(sub?'plans':'trips')+' uses server origin',async()=>{
  const production={...env,SUPABASE_URL:'https://uyvnuvukyvfnklpvbscf.supabase.co',PAYSTACK_MODE:'live',
    PAYSTACK_SECRET_KEY:['sk','live',randomBytes(20).toString('hex')].join('_'),
    APP_BASE_URL:'https://sureseat.netlify.app',PAYSTACK_INITIATION_ENABLED:'true'}
  const service={auth:{getUser:()=>({data:{user:{id,email:'test@example.invalid'}}})},
    rpc:(name,args)=>({data:name==='transport_payment_environment'?'live':{provider_reference:args.p_provider_reference,amount_minor:500,currency:'GHS'}})}
  let callback
  const mock=async(_,options)=>{
    const body=JSON.parse(options.body)
    callback=body.callback_url
    return Response.json({status:true,data:{reference:body.reference,authorization_url:'https://checkout.paystack.com/fixture'}})
  }
  const start=run(sub?'initialize-transport-subscription-payment':'initialize-transport-payment',service,mock,production)
  const response=await start({[sub?'subscriptionId':'bookingId']:id,callback_url:'https://example.invalid/'})
  assert.equal(response.status,200)
  assert.equal(callback,production.APP_BASE_URL+(sub?'/passenger/my-subscription?subscription_payment=return':'/passenger/my-trips?payment=return'))
})

for(const scenario of ['new','update','mismatch','outage','unchanged']) test('customer sync '+scenario,async()=>{
 const calls=[]
 const data={email:'a@example.invalid',first_name:'A',last_name:'B',phone:'+233241234567'}
 const service={rpc:(name,args)=>({abortSignal:()=>{
  assert.equal(name,'transport_customer')
  assert.equal(args.p_user,id)
  return {data}
 }})}
 const fetch=async(url,init)=>{
  calls.push([url,init])
  if(scenario==='outage')throw Error()
  if(scenario==='new'&&calls.length===1)return {status:404}
  return {ok:true,json:async()=>({status:true,data:{...data,first_name:scenario==='unchanged'?'A':'Old',domain:scenario==='mismatch'?'live':'test',customer_code:'CUS_123'}})}
 }
 const sync=new Function('fetch',stripTypeScriptTypes(shared)+'\nreturn syncCustomer')(fetch)
 const ok=await sync(service,env.PAYSTACK_SECRET_KEY,id,data.email)
 assert.equal(ok,!['outage','mismatch'].includes(scenario))
 assert.equal(calls.length,['new','update'].includes(scenario)?2:1)
 if(calls[1]){
  const [url,init]=calls[1]
  assert.equal(init.method,scenario==='new'?'POST':'PUT')
  assert.equal(url,'https://api.paystack.co/customer'+(scenario==='new'?'':'/CUS_123'))
  const {email,...fields}=data
  assert.deepEqual(JSON.parse(init.body),scenario==='new'?{...fields,email}:fields)
 }
})

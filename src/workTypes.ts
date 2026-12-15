export type Scope='passenger'|'driver'|'manage'
export type Entry={id:string;name:string;stops?:string}
export type Staff=Entry&{staff_id:string;email:string;phone:string;department:string;enabled:boolean;linked:boolean}
export type Ride={department?:string;id:string;name:string;pickup:number;dropoff:number;state:string;boarded:string;completed:string}
export type Run={id:string;org:string;company:string;name:string;direction:string;leaves:string;status:string;capacity:number;cutoff:number;vehicle:string;driver:string;remaining:number;stops:{id:number;name:string}[];trips:Ride[]|null}
export type WorkData={events?:{created_at:string;action:string;subject:string;note:string}[];root:boolean;companies:(Entry&{office:string;expires:string;uses:number})[];staff:Staff[];runs:Run[];enquiries:Record<string,string>[];drivers:Entry[];vehicles:Entry[];routes:Entry[];
 contracts:{id:string;status:string;package:string;amount:number;terms:string;starts:string;ends:string;employee_limit:number}[]
 invoices:{id:string;reference:string;total:number;paid:number;due:string;period:string}[]}
export type Pass={qr:string;code:string;reference:string;name:string}
export const timeLabel=(r:Run)=>new Date(r.leaves).toLocaleString('en-GB',{timeZone:'Africa/Accra',dateStyle:'medium',timeStyle:'short'})+' GMT'
export const stopLabel=(r:Run,id:number)=>r.stops.find(s=>s.id===id)?.name??'Stop unavailable'
export const runStep=(r:Run)=>({scheduled:'accept',accepted:'open',boarding:'start',in_progress:'finish'} as Record<string,string>)[r.status]
export const stepLabel:Record<string,string>={accept:'Accept assignment',open:'Open boarding',start:'Start departure',finish:'Complete departure'}
export function tripLine(r:Run,t:Ride){return stopLabel(r,t.pickup)+' → '+stopLabel(r,t.dropoff)}
export const canSchedule=(r:Run)=>['scheduled','accepted'].includes(r.status)&&Date.parse(r.leaves)-r.cutoff*60000>Date.now()
export const workError=(error:unknown)=>{
 const message=error instanceof Error?error.message:String((error as {message?:string})?.message??'')
 return /^(Review driver|Review contract|Review invoice|Choose valid|Invalid roster|Active ride|Check assignment|Company administrator|Employee limit|Public assignment|Crew or vehicle|Check the departure|Ticket unavailable|No pending|Skip unavailable)/.test(message)?message:'Unable to complete this request. Check your access, details and connection.'
}

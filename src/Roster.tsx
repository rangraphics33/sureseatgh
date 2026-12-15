import {download} from './download.ts'
import {useMemo,useState} from 'react'
import type {Staff} from './workTypes.ts'
import {ghPhone} from './services/contact.ts'
const fields=['staff_id','name','email','phone','department','enabled']
function parse(text:string){
 const rows:string[][]=[];let row:string[]=[],word='',quoted=false
 for(let i=0;i<=text.length;i++){
 const ch=text[i]??'\n'
 if(ch==='"'){if(quoted&&text[i+1]==='"'){word+='"';i++}else quoted=!quoted}
 else if(!quoted&&(ch===','||ch==='\n')){row.push(word.trim());word='';if(ch==='\n'){if(row.some(Boolean))rows.push(row);row=[]}}
 else word+=ch
 }
 if(quoted)throw Error()
 return rows
}
async function sheet(file:File){
 if(file.size>5000000)throw Error()
 if(file.name.toLowerCase().endsWith('.csv'))return parse(await file.text())
 const {unzipSync,strFromU8}=await import('fflate')
 let size=0
 const zip=unzipSync(new Uint8Array(await file.arrayBuffer()),{filter:f=>{
 if(!['xl/worksheets/sheet1.xml','xl/sharedStrings.xml'].includes(f.name))return false
 size+=f.originalSize;if(size>20000000)throw Error();return true}})
 const xml=(key:string)=>new DOMParser().parseFromString(strFromU8(zip[key]),'application/xml')
 const strings=zip['xl/sharedStrings.xml']?Array.from(xml('xl/sharedStrings.xml').querySelectorAll('si'),el=>el.textContent??''):[]
 return Array.from(xml('xl/worksheets/sheet1.xml').querySelectorAll('row'),row=>{
 const out:string[]=[]
 for(const cell of row.querySelectorAll('c')){
 const col=(cell.getAttribute('r')??'').replace(/\d/g,'')
 const i=Array.from(col).reduce((n,c)=>26*n+c.charCodeAt(0)-64,0)-1
 if(i<0||i>100||cell.querySelector('f'))throw Error()
 const v=cell.querySelector('v')?.textContent??cell.textContent??''
 out[i]=(cell.getAttribute('t')==='s'?strings[Number(v)]:v)?.trim()??''
 }
 return out})
}
type Props={staff:Staff[];act:(op:string,a:Record<string,unknown>)=>Promise<string>}
export function Roster({staff,act}:Props){
 const [rows,set]=useState<string[][]>([]),[map,assign]=useState<number[]>([]),[message,say]=useState(''),[busy,wait]=useState(false)
 const {valid,errors}=useMemo(()=>{
 const ids=new Set(staff.map(s=>s.staff_id)),emails=new Set(staff.map(s=>s.email))
 const errors:string[][]=[],valid:Record<string,string>[]=[]
 rows.slice(1).forEach((row,i)=>{
 const [staff_id,name,email,phone,department,enabled]=map.map(j=>row[j]?.trim()??'')
 const key=staff_id.toUpperCase(),address=email.toLowerCase()
 const normalized=ghPhone(phone.replace(/^'/,'').replace(/^233/,'+233'))
 const reason=!key||!name?'Missing ID or name':!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(address)?'Invalid email':phone&&!normalized?'Invalid Ghana phone':ids.has(key)||emails.has(address)?'Existing or duplicate ID or email':!['','true','false','yes','no','1','0'].includes(enabled.toLowerCase())?'Check eligibility':''
 if(reason){errors.push([String(i+2),staff_id,reason]);return}
 ids.add(key);emails.add(address)
 valid.push({staff_id:key,name,email:address,phone:normalized,department,enabled:String(!['false','no','0'].includes(enabled.toLowerCase()))})
 })
 return {valid,errors}
 },[staff,rows,map])
 async function submit(){
 if(!confirm('Import '+valid.length+' new roster entries? No accounts will be created.'))return
 wait(true)
 try{for(let i=0;i<valid.length;i+=200){
 const reply=await act('import',{rows:valid.slice(i,i+200)})
 if(!reply){say('Stopped at row '+(i+1)+'. Review remaining records.');return}
 say(Math.min(i+200,valid.length)+' of '+valid.length+' submitted · '+reply)
 }}finally{wait(false)}
 }
 return <div className="work-panel"><button className="button button-secondary" onClick={()=>download('employees',[fields])}>Download template</button>
 <label>CSV or Excel · first sheet, up to 5 MB<input type="file" accept=".csv,.xlsx" disabled={busy} onChange={async e=>{
 const file=e.target.files?.[0];if(!file)return
 set([]);say('')
 try{const data=await sheet(file);if(!data.length||data.length>20001)throw Error()
 set(data);assign(fields.map(k=>data[0].findIndex(h=>h?.toLowerCase().replaceAll(' ','_')===k)))
 }catch{say('Check file size, columns and format. Use plain values and up to 20,000 rows.')}
 }}/></label>
 {rows.length>0&&<><div className="work-grid">{fields.map((name,i)=><label key={name}>{name}<select value={map[i]} onChange={e=>assign(map.map((x,j)=>i===j?Number(e.target.value):x))}><option value="-1">Unmapped</option>{rows[0].map((h,j)=><option key={j} value={j}>{h}</option>)}</select></label>)}</div>
 {valid.slice(0,4).map(r=><p key={r.staff_id}>{r.staff_id} · {r.name} · {r.email}</p>)}
 <p>{valid.length} new · {errors.length} invalid or already present</p>
 {!!errors.length&&<button className="button button-secondary" onClick={()=>download('exceptions',[['Row','Staff ID','Reason'],...errors])}>Download exceptions</button>}
 <button className="button button-primary" disabled={busy||!valid.length} onClick={()=>void submit()}>Confirm import</button></>}
 <p role="status">{message}</p></div>
}
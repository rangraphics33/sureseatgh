export function download(name:string,rows:string[][]){
 const csv=rows.map(row=>row.map(v=>{const s=String(v??'');return '"'+(/^\s*[=+@-]/.test(s)?"'":'')+s.replaceAll('"','""')+'"'}).join(',')).join('\r\n')
 const link=document.createElement('a')
 link.href=URL.createObjectURL(new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8'}));link.download=name+'.csv';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),5000)
}

export function ghPhone(value:string){
 const number=value.replace(/[ ().-]/g,'').replace(/^0/,'+233')
 return /^\+233[235]\d{8}$/.test(number)?number:''
}
export function splitName(value?:string|null){
 const [first,...rest]=(value??'').trim().split(/\s+/)
 return [first,rest.join(' ')]
}

export function ticketLabel(state:string){
 const labels:Record<string,string>={waiting:'Boarding confirmed · Waiting for departure',in_progress:'Journey in progress',completed:'Journey completed',completion_requested:'Completion requested',cancelled:'Booking cancelled',expired:'Booking expired',pending_payment:'Payment processing',boarding:'Ready for boarding',scheduled:'Booking confirmed'}
 return labels[state]??'Refresh your trips'
}

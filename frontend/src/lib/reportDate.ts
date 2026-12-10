export const DEFAULT_REPORT_TIME_ZONE='Asia/Shanghai';

export function reportToday(timeZone:string,now=new Date()):string|undefined{
 try{
  const parts=new Intl.DateTimeFormat('en-US',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
  const part=(type:string)=>parts.find(value=>value.type===type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
 }catch{return undefined;}
}

export function localDateStart(date:string):string{
 return new Date(date+'T00:00:00').toISOString();
}

// The API uses inclusive timestamp bounds; PostgreSQL stores microseconds.
export function localDateEnd(date:string):string{
 const next=new Date(date+'T00:00:00Z');
 next.setUTCDate(next.getUTCDate()+1);
 const midnight=new Date(next.toISOString().split('T')[0]+'T00:00:00');
 return new Date(midnight.getTime()-1).toISOString().replace(/Z$/,'999Z');
}

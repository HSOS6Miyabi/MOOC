export const DEFAULT_REPORT_TIME_ZONE='Asia/Shanghai';

export function reportToday(timeZone:string,now=new Date()):string|undefined{
 try{
  const parts=new Intl.DateTimeFormat('en-US',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
  const part=(type:string)=>parts.find(value=>value.type===type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
 }catch{return undefined;}
}

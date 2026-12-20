import type {MfaFactor} from './mfa';

export type PasskeyOrder='recent'|'oldest';
export function passkeyName(name:string){return name==='Passkey'?'通行密钥':name;}
export function passkeyTimestamp(value:string|null){
 if(!value)return null;
 const stamp=Date.parse(value);
 return Number.isFinite(stamp)?stamp:null;
}
export function sortedPasskeys(factors:readonly MfaFactor[],order:PasskeyOrder){
 return factors.filter(f=>f.kind==='passkey').sort((a,b)=>{
  const first=passkeyTimestamp(a.last_used_at),second=passkeyTimestamp(b.last_used_at);
  if(first===null&&second!==null)return 1;
  if(second===null&&first!==null)return -1;
  if(first!==null&&second!==null&&first!==second)return order==='recent'?second-first:first-second;
  return (passkeyTimestamp(a.created_at)??0)-(passkeyTimestamp(b.created_at)??0)||a.id.localeCompare(b.id);
 });
}

import './admin-date-range.css';
/** UTC calendar days: omitted bounds are open; the server applies a half-open interval. */
export function invalidDateRange(from:string,to:string){return !!from&&!!to&&from>to;}
export function appendDateRange(params:URLSearchParams,from:string,to:string){
 if(from)params.set('date_from',from);
 if(to)params.set('date_to',to);
 return params;
}
export default function AdminDateRange({from,to,disabled=false,onFrom,onTo}:{from:string;to:string;disabled?:boolean;onFrom:(v:string)=>void;onTo:(v:string)=>void}){
 return <><label className="admin-date-field">开始日期（UTC）<input type="date" value={from} max={to||undefined} disabled={disabled} onChange={e=>onFrom(e.target.value)}/></label><label className="admin-date-field">结束日期（UTC）<input type="date" value={to} min={from||undefined} disabled={disabled} onChange={e=>onTo(e.target.value)}/></label></>;
}

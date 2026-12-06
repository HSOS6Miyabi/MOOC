import {useEffect,useState} from 'react';
import {request,type ApiRequestPath} from '../lib/api';

export async function allAdminRows<T extends {id:string}>(endpoint:string,params:URLSearchParams,onProgress:(n:number,total:number)=>void,signal?:AbortSignal):Promise<T[]>{
 const rows:T[]=[],seen=new Set<string>();let total:number|undefined;
 for(let page=1;;page++){
  const q=new URLSearchParams(params);q.set('page',String(page));q.set('page_size','500');
  const data=await request<{items:T[];total:number}>((endpoint+'?'+q) as ApiRequestPath,'GET',undefined,signal);
  if(total===undefined)total=data.total;
  if(data.total!==total)throw new Error('导出期间记录数量发生变化，请重新导出。');
  for(const row of data.items){if(seen.has(row.id))throw new Error('导出期间记录顺序发生变化，请重新导出。');seen.add(row.id);rows.push(row);}
  onProgress(rows.length,total);
  if(rows.length===total)return rows;
  if(!data.items.length||rows.length>total)throw new Error('未能读取完整记录，请重新导出。');
 }
}

export function useAdminColumns(name:string,columns:string[]){
 const storageKey='admin-columns:'+name;
 const [hidden,setHidden]=useState<number[]>(()=>{try{const v=JSON.parse(localStorage.getItem(storageKey)||'[]');return Array.isArray(v)?v.filter((n:unknown)=>typeof n==='number'&&Number.isInteger(n)&&!!columns[n-1]):[];}catch{return [];}});
 useEffect(()=>{try{localStorage.setItem(storageKey,JSON.stringify(hidden));}catch{}},[storageKey,hidden]);
 const control=<details className="admin-column-picker"><summary>列设置</summary><div>{columns.map((label,i)=>label&&<label className="checkbox" key={i}><input type="checkbox" checked={!hidden.includes(i+1)} onChange={e=>{const checked=e.target.checked;setHidden(old=>checked?old.filter(n=>n!==i+1):[...old,i+1]);}}/>{label}</label>)}<button type="button" className="secondary" onClick={()=>setHidden([])}>恢复默认列</button></div></details>;
 return {hidden:hidden.join(' '),control};
}
export function AdminSort({options,sort,direction,onSort,onDirection,disabled}:{options:Record<string,string>;sort:string;direction:string;onSort:(v:string)=>void;onDirection:(v:string)=>void;disabled:boolean}){
 return <><label>排序字段<select aria-label="排序字段" value={sort} disabled={disabled} onChange={e=>onSort(e.target.value)}><option value="">默认顺序</option>{Object.entries(options).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label><label>排序方向<select aria-label="排序方向" value={direction} disabled={disabled||!sort} onChange={e=>onDirection(e.target.value)}><option value="asc">升序</option><option value="desc">降序</option></select></label></>;
}

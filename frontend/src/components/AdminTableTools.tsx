import {useEffect,useRef,useState,type ReactNode} from 'react';
import {request,type ApiRequestPath} from '../lib/api';
import {PAGE_SIZE_OPTIONS,usePersistentPageSize} from '../lib/usePersistentPageSize';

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
 const [preferences,setPreferences]=useState<Record<string,number[]>>({});
 const read=():number[]=>{try{const v:unknown=JSON.parse(localStorage.getItem(storageKey)||'[]');return Array.isArray(v)?v.filter((n):n is number=>typeof n==='number'&&Number.isInteger(n)&&!!columns[n-1]):[];}catch{return [];}};
 const hidden=(preferences[storageKey]??read()).filter(n=>!!columns[n-1]);
 const setHidden=(change:number[]|((old:number[])=>number[]))=>setPreferences(prev=>({...prev,[storageKey]:typeof change==='function'?change((prev[storageKey]??read()).filter(n=>!!columns[n-1])):change}));
 useEffect(()=>{if(preferences[storageKey]!==undefined){try{localStorage.setItem(storageKey,JSON.stringify(preferences[storageKey]));}catch{}}},[storageKey,preferences]);
 const control=<details className="admin-column-picker"><summary>列设置</summary><div>{columns.map((label,i)=>label&&<label className="checkbox" key={i}><input type="checkbox" checked={!hidden.includes(i+1)} onChange={e=>{const checked=e.target.checked;setHidden(old=>checked?old.filter(n=>n!==i+1):[...old,i+1]);}}/>{label}</label>)}<button type="button" className="secondary" onClick={()=>setHidden([])}>恢复默认列</button></div></details>;
 return {hidden:hidden.join(' '),control};
}
export function AdminSort({options,sort,direction,onSort,onDirection,disabled}:{options:Record<string,string>;sort:string;direction:string;onSort:(v:string)=>void;onDirection:(v:string)=>void;disabled:boolean}){
 return <><label className="admin-sort-field">排序字段<select aria-label="排序字段" value={sort} disabled={disabled} onChange={e=>onSort(e.target.value)}><option value="">默认顺序</option>{Object.entries(options).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label><label className="admin-sort-direction">排序方向<select aria-label="排序方向" value={direction} disabled={disabled||!sort} onChange={e=>onDirection(e.target.value)}><option value="asc">升序</option><option value="desc">降序</option></select></label></>;
}

// Complete, in-memory collections use the same controls as paginated admin lists.
export type AdminColumn<T>={id:string;label:string;value?:(row:T)=>string|number|boolean|null|undefined;fixed?:boolean;search?:(row:T)=>string};
export type AdminFilter<T>={id:string;label:string;ariaLabel?:string;options:Record<string,string>;value:(row:T)=>string};

const adminCollator=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});

export function compareAdminValues(a:string|number|boolean|null|undefined,b:string|number|boolean|null|undefined,direction:string){
 if(a==null)return b==null?0:1;
 if(b==null)return -1;
 const order=typeof a==='number'&&typeof b==='number'?a-b:adminCollator.compare(String(a),String(b));
 return direction==='desc'?-order:order;
}

export function PageSizeSelect({pageSize,onPageSize,disabled=false,options=PAGE_SIZE_OPTIONS}:{pageSize:number;onPageSize:(size:number)=>void;disabled?:boolean;options?:readonly number[]}) {
 return <label>每页<select aria-label="每页条数" value={pageSize} disabled={disabled} onChange={e=>onPageSize(Number(e.target.value))}>{options.map(n=><option key={n} value={n}>{n}</option>)}</select></label>;
}

export function AdminPagination({page,total,pageSize,onPage,onPageSize,disabled=false}:{page:number;total:number;pageSize:number;onPage:(page:number)=>void;onPageSize:(size:number)=>void;disabled?:boolean}){
 const pages=Math.max(1,Math.ceil(total/pageSize));
 return <div className="workspace-pagination" role="navigation" aria-label="列表分页"><button type="button" className="secondary" disabled={disabled||page<=1} onClick={()=>onPage(page-1)}>上一页</button><span aria-live="polite">{page} / {pages} 页 · {total} 条</span><button type="button" className="secondary" disabled={disabled||page>=pages} onClick={()=>onPage(page+1)}>下一页</button><PageSizeSelect pageSize={pageSize} onPageSize={onPageSize} disabled={disabled}/></div>;
}

export function AdminList<T>({name,rows,columns,filters=[],renderRow,rowKey,label,disabled=false,regionClassName='',extraFilters,onResetExtraFilters,pageResetKey}:{extraFilters?:ReactNode;onResetExtraFilters?:()=>void;pageResetKey?:string;regionClassName?:string;name:string;rows:T[];columns:AdminColumn<T>[];filters?:AdminFilter<T>[];renderRow:(row:T)=>ReactNode;rowKey:(row:T)=>string;label:string;disabled?:boolean}){
 const [search,setSearch]=useState(''),[sort,setSort]=useState(''),[direction,setDirection]=useState('asc'),[values,setValues]=useState<Record<string,string>>({}),[page,setPage]=useState(1),[pageSize,setPageSize]=usePersistentPageSize('admin-list:'+name,20);
 const cols=useAdminColumns(name,columns.map(c=>c.fixed?'':c.label));
 const query=search.trim().toLocaleLowerCase(),selected=columns.find(c=>c.id===sort);
 let filtered=rows.filter(row=>(!query||columns.some(c=>String(c.search?.(row)??c.value?.(row)??'').toLocaleLowerCase().includes(query)))&&filters.every(f=>!values[f.id]||f.value(row)===values[f.id]));
 const getValue=selected?.value;
 if(getValue)filtered=filtered.map(row=>({row,value:getValue(row)})).sort((a,b)=>compareAdminValues(a.value,b.value,direction)).map(entry=>entry.row);
 const current=Math.min(page,Math.max(1,Math.ceil(filtered.length/pageSize)));
 useEffect(()=>{if(page!==current)setPage(current);},[page,current]);
 useEffect(()=>{if(pageResetKey!==undefined)setPage(1);},[pageResetKey]);
 const changeSort=(id:string)=>{setSort(id);setDirection(sort===id&&direction==='asc'?'desc':'asc');setPage(1);};
 return <><div className="admin-filter-form"><div className="admin-filter-fields"><label>搜索<input aria-label={label+'搜索'} value={search} onChange={e=>{setSearch(e.target.value);setPage(1);}} disabled={disabled}/></label>{filters.map(f=><label key={f.id}>{f.label}<select aria-label={f.ariaLabel} value={values[f.id]??''} disabled={disabled} onChange={e=>{setValues(old=>({...old,[f.id]:e.target.value}));setPage(1);}}><option value="">全部</option>{Object.entries(f.options).map(([id,text])=><option key={id} value={id}>{text}</option>)}</select></label>)}{extraFilters}<AdminSort options={Object.fromEntries(columns.filter(c=>c.value).map(c=>[c.id,c.label]))} sort={sort} direction={direction} disabled={disabled} onSort={id=>{setSort(id);setPage(1);}} onDirection={d=>{setDirection(d);setPage(1);}}/></div><div className="admin-filter-actions">{cols.control}<button type="button" className="secondary" disabled={disabled} onClick={()=>{setSearch('');setValues({});setSort('');setDirection('asc');setPage(1);onResetExtraFilters?.();}}>重置筛选</button></div></div>
 <div className={"table-scroll admin-records "+regionClassName} role="region" aria-label={label} tabIndex={0}><table role="table" className="responsive-record-table admin-configurable-table" data-hidden={cols.hidden}><thead role="rowgroup"><tr role="row">{columns.map(c=><th key={c.id} role="columnheader" scope="col" aria-label={c.label} aria-sort={sort===c.id?(direction==='asc'?'ascending':'descending'):undefined}>{c.value?<button type="button" className="text-button" disabled={disabled} onClick={()=>changeSort(c.id)}>{c.label}<span aria-hidden="true">{sort===c.id?(direction==='asc'?' ↑':' ↓'):''}</span></button>:c.label}</th>)}</tr></thead><tbody role="rowgroup">{filtered.slice((current-1)*pageSize,current*pageSize).map(row=><tr role="row" key={rowKey(row)}>{renderRow(row)}</tr>)}</tbody></table></div>{!filtered.length&&<p className="muted" role="status">暂无符合筛选条件的记录。</p>}<AdminPagination page={current} total={filtered.length} pageSize={pageSize} disabled={disabled} onPage={setPage} onPageSize={n=>{setPageSize(n);setPage(1);}}/></>;
}

export function AdminSortHeader({label,field,sort,direction,onChange,disabled=false}:{label:string;field:string;sort:string;direction:string;onChange:(field:string,direction:string)=>void;disabled?:boolean}){
 return <th role="columnheader" scope="col" aria-label={label} aria-sort={sort===field?(direction==='asc'?'ascending':'descending'):undefined}><button type="button" className="text-button" disabled={disabled} onClick={()=>onChange(field,sort===field&&direction==='asc'?'desc':'asc')}>{label}<span aria-hidden="true">{sort===field?(direction==='asc'?' ↑':' ↓'):''}</span></button></th>;
}

export function AdminPageSelect({label,total,selected,onChange,disabled=false,mobile=false}:{label:string;total:number;selected:number;onChange:(checked:boolean)=>void;disabled?:boolean;mobile?:boolean}){
 const input=useRef<HTMLInputElement>(null);
 const all=total>0&&selected===total;
 useEffect(()=>{if(input.current)input.current.indeterminate=selected>0&&selected<total;},[selected,total]);
 if(mobile)return <button type="button" className="secondary admin-page-select-mobile" disabled={disabled||total===0} onClick={()=>onChange(!all)}>{all?'取消本页选择':'选择本页'}</button>;
 return <input ref={input} type="checkbox" aria-label={label} disabled={disabled||total===0} checked={all} onChange={e=>onChange(e.target.checked)}/>;
}

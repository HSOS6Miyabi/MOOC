import {usePersistentPageSize} from '../lib/usePersistentPageSize';
import {UserIdentity} from '../components/UserAvatar';
import {useEffect,useState} from 'react';
import {request,type Collection} from '../lib/api';
import {Panel,Empty,ErrorMessage} from '../components/ui';
import Library from './Library';
import {csv} from '../lib/export';
import {allAdminRows,useAdminColumns,AdminSort,AdminPagination,AdminSortHeader} from '../components/AdminTableTools';

type Entry=Collection&{owner:string;owner_username?:string|null;owner_avatar_asset_id?:string|null;class_count:number;item_count:number};
export default function AdminCourses(){
 const [data,setData]=useState<{items:Entry[];total:number}|null>(null);
 const [search,setSearch]=useState(''),[query,setQuery]=useState(''),[filter,setFilter]=useState(''),[page,setPage]=useState(1);
 const [sort,setSort]=useState(''),[direction,setDirection]=useState('asc'),[secondary,setSecondary]=useState(''),[exporting,setExporting]=useState(false),[progress,setProgress]=useState('');
 const [pageSize,setPageSize]=usePersistentPageSize('admin-courses',50);
 const cols=useAdminColumns('collections',['','负责人','类型 / 状态','内容 / 教学班','']);
 const queryParams=()=>new URLSearchParams({search:query,filter,sort,direction,secondary_filter:secondary});
 async function exportAll(){setExporting(true);setError('');try{const rows=await allAdminRows<Entry>('/admin/collections',queryParams(),(n,total)=>setProgress(n+' / '+total));csv('课程与资料-全部记录',['名称','负责人','类型','状态','内容数','教学班数'],rows.map(r=>[r.name,r.owner,r.kind==='course'?'课程集':'资料集',r.deleted?'回收站':r.published?'已发布':'草稿',r.item_count,r.class_count]));}catch(e){setError((e as Error).message);}finally{setExporting(false);setProgress('');}}
 const [selected,setSelected]=useState<Entry|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[generation,setGeneration]=useState(0);
 useEffect(()=>{
  if(selected)return;
  let active=true;setBusy(true);setError('');
  const params=queryParams();params.set('page',String(page));params.set('page_size',String(pageSize));
  request<{items:Entry[];total:number}>(`/admin/collections?${params}`).then(value=>{if(active){setData(value);const last=Math.max(1,Math.ceil(value.total/pageSize));if(page>last)setPage(last);}}).catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setBusy(false);});
  return()=>{active=false;};
 },[query,filter,page,selected,generation,secondary,sort,direction,pageSize]);
 if(selected)return <Library initialCollection={selected} onReturn={()=>setSelected(null)}/>;
 const sortHeader=(label:string,field:string)=><AdminSortHeader label={label} field={field} sort={sort} direction={direction} disabled={busy||exporting} onChange={(s,d)=>{setSort(s);setDirection(d);setPage(1);}}/>;
 return <Panel title="课程与资料管理">
  <form className="admin-filter-form" onSubmit={e=>{e.preventDefault();setQuery(search);setPage(1);setGeneration(value=>value+1);}}>
   <div className="admin-filter-fields"><label>搜索<input placeholder="集合名称或负责人" value={search} onChange={e=>setSearch(e.target.value)}/></label>
   <label>类型<select value={filter} onChange={e=>{setFilter(e.target.value);setPage(1);}}><option value="">全部</option><option value="course">课程集</option><option value="resource">资料集</option></select></label>
   <label>状态<select value={secondary} disabled={busy||exporting} onChange={e=>{setSecondary(e.target.value);setPage(1);}}><option value="">全部</option><option value="published">已发布</option><option value="draft">草稿</option><option value="deleted">回收站</option></select></label><AdminSort options={{name:'名称',owner:'负责人',kind:'类型',items:'内容数',created:'创建时间'}} sort={sort} direction={direction} disabled={busy||exporting} onSort={v=>{setSort(v);setPage(1);}} onDirection={v=>{setDirection(v);setPage(1);}}/></div><div className="admin-filter-actions"><button type="submit" disabled={busy||exporting}>查询</button>
   <button type="button" className="secondary" disabled={busy} onClick={()=>setGeneration(value=>value+1)}>刷新</button>
  <button type="button" className="secondary" disabled={!data||busy||exporting} onClick={()=>void exportAll()}>{exporting?'正在导出 '+progress:'导出全部记录'}</button>{cols.control}<button type="button" className="secondary" disabled={busy||exporting} onClick={()=>{setSearch('');setQuery('');setFilter('');setSecondary('');setSort('');setDirection('asc');setPage(1);}}>重置筛选</button></div></form>
  <ErrorMessage message={error}/>
  {busy&&!data?<p role="status">正在加载…</p>:!data?.items.length?<Empty>暂无符合条件的课程或资料。</Empty>:<div className="table-scroll admin-records" role="region" aria-label="课程与资料管理表" tabIndex={0}><table className="responsive-record-table admin-configurable-table" data-hidden={cols.hidden} role="table"><thead role="rowgroup"><tr role="row">{sortHeader('名称','name')}{sortHeader('负责人','owner')}{sortHeader('类型 / 状态','kind')}{sortHeader('内容 / 教学班','items')}<th role="columnheader">操作</th></tr></thead><tbody role="rowgroup">{data.items.map(row=><tr role="row" key={row.id}><td role="cell" data-label="名称"><strong>{row.name}</strong></td><td role="cell" data-label="负责人"><UserIdentity name={row.owner} username={row.owner_username} assetId={row.owner_avatar_asset_id} size={32}/></td><td role="cell" data-label="类型 / 状态">{row.kind==='course'?'课程集':'资料集'}<small>{row.deleted?'回收站':row.published?'已发布':'草稿'}</small></td><td role="cell" data-label="内容 / 教学班">{row.item_count} 项内容<small>{row.class_count} 个教学班</small></td><td role="cell" data-label="操作"><button type="button" className="text-button" onClick={()=>setSelected(row)}>进入管理</button></td></tr>)}</tbody></table></div>}
  <AdminPagination page={page} total={data?.total||0} pageSize={pageSize} disabled={busy||exporting} onPage={setPage} onPageSize={n=>{setPageSize(n);setPage(1);}}/>
 </Panel>;
}

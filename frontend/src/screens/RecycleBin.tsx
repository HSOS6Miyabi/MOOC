import {usePersistentPageSize} from '../lib/usePersistentPageSize';
import {AdminSort,AdminSortHeader,useAdminColumns,AdminPageSelect} from '../components/AdminTableTools';
import {useEffect,useState} from 'react';
import {RECYCLE_SELECTION_LIMIT,updateRecycleSelection} from '../lib/recycleSelection';
import {RefreshCw,RotateCcw,Trash2} from 'lucide-react';
import {request,type ApiRequestPath} from '../lib/api';
import {Empty,ErrorMessage,PageHeading,Panel} from '../components/ui';

const kinds={
 class:'教学班',
 collection:'课程集 / 资料集',
 item:'课程 / 资料',
 comment:'评论',
 assessment:'作业 / 实验 / 考试',
 question:'题库题目',
 faq:'常见问答',
 draft:'备课草稿',
 conversation:'AI 会话',
 asset:'附件 / 文件',
} as const;
type Kind=keyof typeof kinds;
type Entry={kind:Kind;id:string;title:string;scope:string;deleted_at:string;purge_after:string;restorable:boolean};
type Response={items:Entry[];has_more:boolean;retention_days:number};
const dateFormat=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function timeLabel(value:string){return dateFormat.format(new Date(value));}

export default function RecycleBin({isAdmin=false,embedded=false}:{isAdmin?:boolean;embedded?:boolean}={}){
 const [kind,setKind]=useState(''),[offset,setOffset]=useState(0),[revision,setRevision]=useState(0),[pageSize,setPageSize]=usePersistentPageSize('recycle-bin',50,[20,50,100]),[sort,setSort]=useState(''),[direction,setDirection]=useState('desc'),[restorable,setRestorable]=useState('');
 const cols=useAdminColumns('recycle-bin',['','','所属位置','删除时间','预计清理时间','']);
 const changeSort=(s:string,d:string)=>{setSort(s);setDirection(d);setOffset(0);};
 const [search,setSearch]=useState(''),[query,setQuery]=useState(''),[selected,setSelected]=useState<Record<string,Entry>>({});
 const key=(e:Entry)=>e.kind+':'+e.id;
 const entries=Object.values(selected);
 function select(e:Entry,checked:boolean){setSelected(old=>updateRecycleSelection(old,[e],key,checked));}
 const [data,setData]=useState<Response|null>(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState('');
 const [error,setError]=useState(''),[loadError,setLoadError]=useState(''),[notice,setNotice]=useState('');
 const pageRows=data?.items??[];
 const pageSelected=pageRows.filter(e=>!!selected[key(e)]).length;
 const selectionFull=entries.length>=RECYCLE_SELECTION_LIMIT;
 const pageSelectionDisabled=loading||!!busy||(selectionFull&&pageSelected<pageRows.length);
 const selectPage=(checked:boolean)=>setSelected(old=>updateRecycleSelection(old,pageRows,key,checked));
 useEffect(()=>{
  const controller=new AbortController();
  setLoading(true);setLoadError('');
  const params=new URLSearchParams({offset:String(offset),search:query,page_size:String(pageSize),sort,direction});if(restorable)params.set('restorable',restorable);
  if(kind)params.set('kind',kind);
  void request<Response>(('/recycle-bin?'+params.toString()) as ApiRequestPath,'GET',undefined,controller.signal)
   .then(value=>{if(!controller.signal.aborted){if(offset>0&&!value.items.length){setOffset(Math.max(0,offset-pageSize));return;}setData(value);}})
   .catch(e=>{if(!controller.signal.aborted){setData(null);setLoadError((e as Error).message);}})
   .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return ()=>controller.abort();
 },[kind,offset,revision,query,pageSize,sort,direction,restorable]);
 async function restore(entry:Entry){
  setBusy(entry.id);setError('');setNotice('');
  try{
   await request(('/recycle-bin/'+entry.kind+'/'+entry.id+'/restore') as ApiRequestPath,'POST',{});
   setNotice('已恢复：'+entry.title);select(entry,false);
   if(offset>0&&data?.items.length===1)setOffset(Math.max(0,offset-pageSize));
   setRevision(value=>value+1);
  }catch(e){setError((e as Error).message);}
  finally{setBusy('');}
 }
 async function batch(purge:boolean,due=false){
  if(purge&&!window.confirm(due?'立即清理所有已到期内容？':'永久清理选中的 '+entries.length+' 项内容？此操作无法撤销。'))return;
  setBusy('batch');setError('');setNotice('');
  try{
   const items=due?[]:entries.map(({kind,id})=>({kind,id}));
   if(purge){await request('/admin/recycle-bin/cleanup','POST',{items});setSelected({});setNotice('清理已提交，符合条件的文件将由后台删除。');}
   else {const result=await request<{items:{kind:Kind;id:string;ok:boolean;error?:string}[]}>('/recycle-bin/restore-batch','POST',{items});const failed=result.items.filter(r=>!r.ok);setSelected(old=>Object.fromEntries(Object.entries(old).filter(([k])=>failed.some(r=>r.kind+':'+r.id===k))));setNotice('已恢复 '+(result.items.length-failed.length)+' 项，失败 '+failed.length+' 项。');if(failed.length)setError(failed.map(r=>(selected[r.kind+':'+r.id]?.title||r.id)+'：'+r.error).join('；'));}
   setOffset(0);setRevision(v=>v+1);
  }catch(e){setError((e as Error).message);}finally{setBusy('');}
 }
 return <>
  {!embedded&&<PageHeading eyebrow="RECYCLE BIN" title="回收站" description="管理已删除的教学班、教学内容、讨论、会话和无引用的文件。">
   <button type="button" className="secondary" disabled={loading||!!busy} onClick={()=>setRevision(value=>value+1)}><RefreshCw size={16}/>刷新</button>
  </PageHeading>}
  <ErrorMessage message={loadError}/><ErrorMessage message={error}/>
  {notice&&<p className="notice" role="status">{notice}</p>}
  <Panel>
   <div className="section-actions">
    <div>
     <h2>可恢复内容</h2>{embedded&&<button type="button" className="secondary" disabled={loading||!!busy} onClick={()=>{setError('');setRevision(v=>v+1);}}>刷新</button>}
     <p className="muted">{data?'内容在回收站保留 '+data.retention_days+' 天，期满自动清理。':loadError?'自动清理设置读取失败。':'正在读取自动清理设置。'}仍被其他内容或历史作答引用的文件会保留。</p>
    </div>
   </div>
   <form className="admin-filter-form" onSubmit={e=>{e.preventDefault();setQuery(search.trim());setOffset(0);setSelected({});setRevision(v=>v+1);}}><div className="admin-filter-fields"><label>搜索<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="名称或所属位置" disabled={!!busy}/></label><label>内容类型<select aria-label="内容类型" value={kind} disabled={!!busy} onChange={e=>{setKind(e.target.value);setOffset(0);setNotice('');setSelected({});}}>
     <option value="">全部类型</option>{Object.entries(kinds).map(([key,label])=><option value={key} key={key}>{label}</option>)}
    </select></label><label>恢复条件<select value={restorable} disabled={loading||!!busy} onChange={e=>{setRestorable(e.target.value);setOffset(0);setSelected({});}}><option value="">全部</option><option value="true">可直接恢复</option><option value="false">需先恢复所属内容</option></select></label><AdminSort options={{title:'名称',kind:'类型',scope:'所属位置',deleted:'删除时间'}} sort={sort} direction={direction} disabled={loading||!!busy} onSort={s=>changeSort(s,direction)} onDirection={d=>changeSort(sort,d)}/></div><div className="admin-filter-actions">{cols.control}<button type="submit" disabled={loading||!!busy}>查询</button><button type="button" className="secondary" disabled={loading||!!busy} onClick={()=>{setSearch('');setQuery('');setKind('');setRestorable('');changeSort('','desc');setSelected({});}}>重置筛选</button></div></form>
   <div className="section-actions"><span className="muted">已选择 {entries.length} 项（可跨页，最多 {RECYCLE_SELECTION_LIMIT} 项）</span><div className="actions"><AdminPageSelect mobile label="选择当前页内容" total={pageRows.length} selected={pageSelected} disabled={pageSelectionDisabled} onChange={selectPage}/><button type="button" className="secondary" disabled={!!busy||!entries.length} onClick={()=>setSelected({})}>取消选择</button><button type="button" disabled={loading||!!busy||!data||!entries.length||entries.length>RECYCLE_SELECTION_LIMIT} onClick={()=>void batch(false)}>批量恢复</button>{isAdmin&&<><button type="button" className="secondary" disabled={loading||!!busy||!data||!entries.length||entries.length>RECYCLE_SELECTION_LIMIT} onClick={()=>void batch(true)}>永久清理选中项</button><button type="button" className="secondary" disabled={loading||!!busy} onClick={()=>void batch(true,true)}>立即清理到期内容</button></>}</div></div>
   {selectionFull&&<p className="muted" role="status">已达到选择上限，取消部分选择后可继续选择。</p>}
   {loading?<p role="status" className="muted">正在读取回收站…</p>:!data?.items.length?<Empty><Trash2 size={24}/><span>{loadError?'暂时无法读取回收站。':'回收站没有符合条件的内容。'}</span></Empty>:
    <div className="table-scroll admin-records" role="region" aria-label="回收站内容" tabIndex={0}>
     <table className="responsive-record-table admin-configurable-table" data-hidden={cols.hidden} role="table">
      <thead role="rowgroup"><tr role="row"><th role="columnheader"><AdminPageSelect label="选择当前页内容" total={pageRows.length} selected={pageSelected} disabled={pageSelectionDisabled} onChange={selectPage}/></th><AdminSortHeader label="名称 / 类型" field="title" sort={sort} direction={direction} onChange={changeSort} disabled={loading||!!busy}/><AdminSortHeader label="所属位置" field="scope" sort={sort} direction={direction} onChange={changeSort} disabled={loading||!!busy}/><AdminSortHeader label="删除时间" field="deleted" sort={sort} direction={direction} onChange={changeSort} disabled={loading||!!busy}/><th role="columnheader">预计清理时间</th><th role="columnheader">操作</th></tr></thead>
      <tbody role="rowgroup">{data.items.map(entry=><tr role="row" key={entry.kind+':'+entry.id}>
       <td role="cell" data-label="选择"><input type="checkbox" aria-label={'选择 '+entry.title} checked={!!selected[key(entry)]} disabled={!!busy||(selectionFull&&!selected[key(entry)])} onChange={e=>select(entry,e.target.checked)}/></td><td role="cell" data-label="名称 / 类型"><strong style={{overflowWrap:'anywhere'}}>{entry.title}</strong><small>{kinds[entry.kind]}</small></td>
       <td role="cell" data-label="所属位置">{entry.scope}</td>
       <td role="cell" data-label="删除时间"><time dateTime={entry.deleted_at}>{timeLabel(entry.deleted_at)}</time></td>
       <td role="cell" data-label="预计清理时间"><time dateTime={entry.purge_after}>{timeLabel(entry.purge_after)}</time></td>
       <td role="cell" data-label="操作">{entry.restorable?<button type="button" className="secondary" aria-label={'恢复 '+entry.title} disabled={!!busy} onClick={()=>void restore(entry)}><RotateCcw size={15}/>{busy===entry.id?'恢复中…':'恢复'}</button>:<span className="muted">先恢复所属内容</span>}</td>
      </tr>)}</tbody>
     </table>
    </div>}
   <div className="section-actions">
    <span className="muted">第 {Math.floor(offset/pageSize)+1} 页</span><label>每页<select aria-label="每页条数" value={pageSize} disabled={loading||!!busy} onChange={e=>{setPageSize(Number(e.target.value));setOffset(0);}}>{[20,50,100].map(n=><option key={n} value={n}>{n}</option>)}</select></label>
    <div className="actions"><button type="button" className="secondary" disabled={loading||!!busy||offset===0||!data} onClick={()=>setOffset(Math.max(0,offset-pageSize))}>上一页</button><button type="button" className="secondary" disabled={loading||!!busy||!data?.has_more} onClick={()=>setOffset(offset+pageSize)}>下一页</button></div>
   </div>
  </Panel>
 </>;
}

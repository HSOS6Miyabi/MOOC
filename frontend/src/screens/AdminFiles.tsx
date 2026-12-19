import {usePersistentPageSize} from '../lib/usePersistentPageSize';
import {PageSizeSelect} from '../components/AdminTableTools';
import {UserIdentity} from '../components/UserAvatar';
import {useEffect,useRef,useState,type ReactNode} from 'react';
import {useNavigationProtection} from '../lib/navigationGuard';
import {Download,ExternalLink,RefreshCw} from 'lucide-react';
import {request} from '../lib/api';
import {allows,useModuleFeatures} from '../lib/features';
import {Panel,ErrorMessage,Empty} from '../components/ui';
import Modal from '../components/Modal';
import './admin-files.css';

type FileRecord={
 id:string;name:string;owner:string;username:string;avatar_asset_id?:string|null;media_type:string;size:number;state:string;
 provider:string;provider_name:string;created_at:string;recycle_at:string|null;purge_after:string|null;
 download_ready:boolean;preview_ready:boolean;
};
type Ref={kind:string;id:string|null;title:string;revision:number|null;asset_id:string;scope:string|null};
type Detail={file:FileRecord;references:Ref[];reference_total:number;reference_page:number;reference_page_size?:number};
type FilePage={items:FileRecord[];total:number;providers:{id:string;name:string}[]};
const names:Record<string,string>={item:'教学内容',subtitle:'字幕',item_image:'内容图片',item_history:'内容历史版本',comment:'讨论',question:'题库',assessment:'作业或考试',attempt:'历史作答',draft:'教学草稿',faq:'课程问答',conversation:'助教会话',template:'课程模板',avatar:'用户头像',upload:'上传会话',storage_upload:'对象存储上传',job:'后台任务',asset:'关联文件',setting:'系统配置'};
const states:Record<string,string>={ready:'就绪',processing:'处理中',failed:'失败',recycled:'已回收'};
const fileState=(f:FileRecord)=>f.recycle_at?'recycled':f.state;
function size(n:number){if(n<1024)return n+' B';if(n<1024**2)return (n/1024).toFixed(1)+' KiB';if(n<1024**3)return (n/1024**2).toFixed(1)+' MiB';return (n/1024**3).toFixed(2)+' GiB';}
const date=(v:string)=>new Date(v).toLocaleString('zh-CN');
const fileUrl=(id:string,preview=false)=>'/api/v1/assets/'+id+(preview?'/preview':'')+'?proxy=1';
function previewUrl(file:FileRecord){
 if(file.preview_ready)return fileUrl(file.id,true);
 if(file.download_ready&&/^(image|video|audio)\//.test(file.media_type))return fileUrl(file.id);
 return null;
}
function Field({label,value,wide=false}:{label:string;value:ReactNode;wide?:boolean}){
 return <div className={wide?'file-field-wide':''}><dt>{label}</dt><dd>{value}</dd></div>;
}
export default function AdminFiles(){
 const [pageSize,setPageSize]=usePersistentPageSize('admin-files',50);
 const [refPageSize,setRefPageSize]=usePersistentPageSize('admin-file-references',20);
 const recycleEnabled=allows(useModuleFeatures().data,'recycle');
 const [search,setSearch]=useState(''),[query,setQuery]=useState(''),[state,setState]=useState(''),[media,setMedia]=useState(''),[provider,setProvider]=useState(''),[sort,setSort]=useState('created'),[page,setPage]=useState(1),[revision,setRevision]=useState(0);
 const [data,setData]=useState<FilePage|null>(null),[detail,setDetail]=useState<Detail|null>(null),[target,setTarget]=useState<string|null>(null),[name,setName]=useState(''),[error,setError]=useState(''),[detailError,setDetailError]=useState(''),[busy,setBusy]=useState(false),[saving,setSaving]=useState(false),[notice,setNotice]=useState(''),[refPage,setRefPage]=useState(1),[refLoading,setRefLoading]=useState(false);
 useEffect(()=>{
  const controller=new AbortController();setBusy(true);setError('');
  const params=new URLSearchParams({search:query,state,media,provider,sort,page:String(page),page_size:String(pageSize)});
  void request<FilePage>(`/admin/files?${params}`,'GET',undefined,controller.signal).then(v=>{
   if(controller.signal.aborted)return;
   const last=Math.max(1,Math.ceil(v.total/pageSize));
   if(page>last){setPage(last);return;}
   setData(v);
  }).catch(e=>{if(!controller.signal.aborted)setError(e.message);}).finally(()=>{if(!controller.signal.aborted)setBusy(false);});
  return()=>controller.abort();
 },[query,state,media,provider,sort,page,pageSize,revision]);
 useEffect(()=>{
  if(!target)return;
  const controller=new AbortController();setDetailError('');setRefLoading(true);
  void request<Detail>(`/admin/files/${target}?reference_page=${refPage}&reference_page_size=${refPageSize}`,'GET',undefined,controller.signal).then(v=>{
   if(controller.signal.aborted)return;
   const last=Math.max(1,Math.ceil(v.reference_total/refPageSize));
   if(refPage>last){setRefPage(last);return;}
   setDetail(v);
  }).catch(e=>{if(!controller.signal.aborted)setDetailError(e.message);}).finally(()=>{if(!controller.signal.aborted)setRefLoading(false);});
  return()=>controller.abort();
 },[target,revision,refPage,refPageSize]);
 useEffect(()=>{if(detail)setName(detail.file.name);},[detail?.file.id,detail?.file.name]);
 function openDetail(id:string){setDetail(null);setName('');setRefPage(1);setNotice('');setTarget(id);}
 const renamePending=!!target&&!!detail&&!detail.file.recycle_at&&name.trim()!==detail.file.name;
 const mutation=useRef(false);
 const closeMessage='文件名尚未保存，是否放弃修改？';
 useNavigationProtection(renamePending,closeMessage,saving);
 function closeDetail(){if(!mutation.current&&!saving&&(!renamePending||window.confirm(closeMessage)))setTarget(null);}
 function reset(){setSearch('');setQuery('');setState('');setMedia('');setProvider('');setSort('created');setPage(1);setRevision(v=>v+1);}
 async function manage(action:'rename'|'restore'|'purge'){
  if(!detail||mutation.current||saving||refLoading||detail.reference_page!==refPage||(detail.reference_page_size??20)!==refPageSize||(action!=='rename'&&!recycleEnabled))return;
  if(action==='purge'&&!window.confirm('永久清理 '+detail.file.name+'？此操作不可撤销。'))return;
  mutation.current=true;setSaving(true);setDetailError('');setNotice('');
  try{
   const f=detail.file;
   if(action==='rename'){const nextName=name.trim();await request(`/admin/files/${f.id}`,'PATCH',{name:nextName,expected_name:f.name});setDetail(previous=>previous?{...previous,file:{...previous.file,name:nextName}}:previous);setName(nextName);}
   else if(action==='restore')await request(`/assets/${f.id}/restore`,'POST',{});
   else {await request('/admin/recycle-bin/cleanup','POST',{items:[{kind:'asset',id:f.id}]});setTarget(null);}
   setNotice(action==='rename'?'文件名已更新。':action==='restore'?'文件已恢复。':'文件已清理。');
   setRevision(v=>v+1);
  }catch(e){setDetailError((e as Error).message);}finally{mutation.current=false;setSaving(false);}
 }
 const pages=Math.max(1,Math.ceil((data?.total||0)/pageSize));
 const file=detail?.file;
 const preview=file?previewUrl(file):null;
 const refMatches=detail?.reference_page===refPage&&(detail.reference_page_size??20)===refPageSize;
 const refBusy=refLoading||saving||!refMatches;
 return <>
  <ErrorMessage message={error}/>{notice&&!target&&<p className="notice" role="status">{notice}</p>}
  <Panel title="全站文件管理">
   <form className="admin-filter-form admin-file-filters" onSubmit={e=>{e.preventDefault();setQuery(search);setPage(1);setRevision(v=>v+1);}}>
    <div className="admin-filter-fields"><label>搜索文件<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="文件名、编号、所有者"/></label>
    <label>状态<select value={state} onChange={e=>{setState(e.target.value);setPage(1);}}><option value="">全部</option>{Object.entries(states).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
    <label>媒体类型<select value={media} onChange={e=>{setMedia(e.target.value);setPage(1);}}><option value="">全部</option><option value="image/">图片</option><option value="video/">视频</option><option value="audio/">音频</option><option value="application/">文档与其他文件</option><option value="text/">文本</option></select></label>
    <label>存储位置<select value={provider} onChange={e=>{setProvider(e.target.value);setPage(1);}}><option value="">全部存储位置</option>{data?.providers.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    <label>排序<select value={sort} onChange={e=>{setSort(e.target.value);setPage(1);}}><option value="created">最新创建</option><option value="name">文件名称</option><option value="size">文件大小</option></select></label>
    </div><div className="admin-filter-actions"><button type="submit" disabled={busy}>查询</button><button type="button" className="secondary" onClick={reset}>重置筛选</button>
   </div></form>
   <div className="section-actions file-list-summary"><p className="muted" role="status">{busy?'正在加载…':error?'查询失败':'共 '+(data?.total||0)+' 个文件'}</p><button type="button" className="secondary" disabled={busy} onClick={()=>setRevision(v=>v+1)}><RefreshCw size={15}/>刷新</button></div>
   {!error&&(!data?.items.length&&!busy?<Empty>暂无符合条件的文件。</Empty>:<div className="table-scroll admin-records" role="region" aria-label="全站文件表" tabIndex={0}><table className="responsive-record-table" role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader">文件名称 / 类型</th><th role="columnheader">所有者</th><th role="columnheader">大小</th><th role="columnheader">存储位置</th><th role="columnheader">状态</th><th role="columnheader">创建时间</th><th role="columnheader">操作</th></tr></thead><tbody role="rowgroup">{data?.items.map(f=><tr role="row" key={f.id}><td role="cell" data-label="文件名称 / 类型" className="file-cell"><strong>{f.name}</strong><small>{f.media_type}</small></td><td role="cell" data-label="所有者"><UserIdentity name={f.owner} username={f.username} assetId={f.avatar_asset_id}/></td><td role="cell" data-label="大小">{size(f.size)}</td><td role="cell" data-label="存储位置">{f.provider_name}</td><td role="cell" data-label="状态"><span className={'file-state file-state-'+fileState(f)}>{states[fileState(f)]||f.state}</span></td><td role="cell" data-label="创建时间">{date(f.created_at)}</td><td role="cell" data-label="操作"><button type="button" className="text-button" disabled={busy} onClick={()=>openDetail(f.id)}>详情与引用</button></td></tr>)}</tbody></table></div>)}
   <div className="workspace-pagination" role="navigation" aria-label="文件分页"><PageSizeSelect pageSize={pageSize} onPageSize={size=>{setPageSize(size);setPage(1);}} disabled={busy}/><button type="button" className="secondary" disabled={busy||page<=1} onClick={()=>setPage(p=>p-1)}>上一页</button><span>{page} / {pages} 页</span><button type="button" className="secondary" disabled={busy||page>=pages} onClick={()=>setPage(p=>p+1)}>下一页</button></div>
  </Panel>
  {target&&<Modal title="文件详情与引用" className="admin-file-modal" onDismiss={closeDetail}><div className="dialog">
   <h2>文件详情与引用</h2>
   <ErrorMessage message={detailError}/>{detailError&&<button type="button" className="secondary" disabled={refLoading||saving} onClick={()=>setRevision(v=>v+1)}>重试查询</button>}
   {notice&&<p className="notice" role="status">{notice}</p>}
   {!detail&&!detailError&&<p role="status">正在加载…</p>}
   {detail&&file&&<>
    <div className="file-detail-heading"><strong>{file.name}</strong><span className={'file-state file-state-'+fileState(file)}>{states[fileState(file)]||file.state}</span></div>
    <dl className="file-detail-grid">
     <Field label="所有者" value={<UserIdentity name={file.owner} username={file.username} assetId={file.avatar_asset_id}/>}/>
     <Field label="存储位置" value={file.provider_name+' · '+size(file.size)}/>
     <Field label="媒体类型" value={file.media_type}/>
     <Field label="创建时间" value={date(file.created_at)}/>
     <Field label="文件编号" value={file.id} wide/>
     {file.purge_after&&<Field label="预计清理时间" value={date(file.purge_after)} wide/>}
    </dl>
    {!file.recycle_at&&<form onSubmit={e=>{e.preventDefault();void manage('rename');}} className="file-rename-form">
     <label>文件名称<input required maxLength={255} disabled={saving} value={name} onChange={e=>setName(e.target.value)}/></label>
     <div className="file-detail-actions"><button type="submit" disabled={refBusy||!name.trim()||name.trim()===file.name}>保存文件名</button>{file.download_ready&&<a className="secondary" href={fileUrl(file.id)} download={file.name}><Download size={16}/>下载文件</a>}{preview&&<a className="secondary" href={preview} target="_blank" rel="noopener noreferrer"><ExternalLink size={16}/>查看预览</a>}</div>
    </form>}
    {file.recycle_at&&recycleEnabled&&<div className="file-detail-actions"><button disabled={refBusy} onClick={()=>void manage('restore')}>恢复文件</button><button className="secondary" disabled={refBusy} onClick={()=>void manage('purge')}>永久清理</button></div>}
    {file.recycle_at&&!recycleEnabled&&<p className="muted">回收站功能已停用。</p>}
    <section className="file-reference-section"><h3>引用记录（{detail.reference_total}）</h3><p className="muted">包含当前内容、历史版本、任务及关联文件。</p>
     {refLoading?<p role="status">正在读取引用记录…</p>:!refMatches?<p className="muted">引用记录暂不可用，请重试查询。</p>:!detail.reference_total?<Empty>未发现引用记录。</Empty>:<div className="table-scroll"><table className="responsive-record-table" role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader">类型</th><th role="columnheader">引用对象 / 所属位置</th><th role="columnheader">版本</th></tr></thead><tbody role="rowgroup">{detail.references.map(r=><tr role="row" key={JSON.stringify([r.kind,r.id,r.title,r.revision,r.asset_id])}><td role="cell" data-label="类型">{names[r.kind]||r.kind}</td><td role="cell" data-label="引用对象" className="file-cell"><strong>{r.title}</strong>{r.scope&&<small>{r.scope}</small>}<small>{r.id}</small>{r.asset_id!==file.id&&<small>间接引用：{r.asset_id}</small>}</td><td role="cell" data-label="版本">{r.revision??'—'}</td></tr>)}</tbody></table><div className="workspace-pagination" role="navigation" aria-label="引用记录分页"><PageSizeSelect pageSize={refPageSize} onPageSize={size=>{setRefPageSize(size);setRefPage(1);}} disabled={refBusy}/><button type="button" className="secondary" disabled={refBusy||detail.reference_page<=1} onClick={()=>setRefPage(detail.reference_page-1)}>上一页</button><span>{detail.reference_page} / {Math.max(detail.reference_page,Math.ceil(detail.reference_total/refPageSize))}</span><button type="button" className="secondary" disabled={refBusy||detail.reference_page*refPageSize>=detail.reference_total} onClick={()=>setRefPage(detail.reference_page+1)}>下一页</button></div></div>}
    </section>
   </>}
   <div className="file-dialog-footer"><button type="button" className="secondary" disabled={saving} onClick={closeDetail}>关闭</button></div>
  </div></Modal>}
 </>;
}

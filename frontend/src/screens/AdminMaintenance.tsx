import {usePersistentPageSize} from '../lib/usePersistentPageSize';
import {PageSizeSelect} from '../components/AdminTableTools';
import AdminDateRange,{invalidDateRange} from '../components/AdminDateRange';
import {useCallback,useEffect,useRef,useState} from 'react';
import {Archive,CalendarClock,DatabaseBackup,ExternalLink,RefreshCw} from 'lucide-react';
import {ApiError,request} from '../lib/api';
import {Panel,ErrorMessage,Empty} from '../components/ui';
import './admin-maintenance.css';

type Backup={id:string;created_at:string;history_time_source?:'directory_mtime';components:string[];bytes:number;file_count:number;valid:boolean;error?:string};
type Job={id:string;kind:'backup'|'restore';created_at:string;updated_at:string;components:string[];source?:string;requested_by?:string;status:string;phase:string;progress:number;error?:string;database?:string;storage?:string};
type Schedule={enabled:boolean;frequency:'daily'|'weekly';time:string;timezone:string;weekday:number;revision:string;next_run_at:string|null;last_job_id:string|null;error?:string};
type MaintenanceState={history_filter_version?:number;backups:Backup[];jobs:Job[];active:Job[];plan:Job|null;schedule:Schedule;metrics:{backup_count:number;backup_bytes:number;invalid_count:number;running:number};backup_total:number;job_total:number;backup_page_size?:number;job_page_size?:number};
type Connection={url:string|null;configured:boolean;connected:boolean;state?:MaintenanceState};
const labels:Record<string,string>={database:'数据库',local:'本地文件',objects:'S3 对象',backup:'备份',restore:'恢复',planned:'待停机执行',running:'执行中',completed:'已完成',available:'可用',invalid:'不可用',failed:'失败',cancelled:'已取消',prepare:'准备',verify:'校验完整性',files:'恢复文件',complete:'完成',awaiting_maintenance:'等待维护窗口',main:'管理后台',independent:'维护控制台',scheduled:'定时备份'};
const weekdayNames=['星期一','星期二','星期三','星期四','星期五','星期六','星期日'];
const date=(value:string)=>new Date(value).toLocaleString('zh-CN',{hour12:false});
const components=(values:string[])=>values.map(v=>labels[v]||v).join('、');
const scopeName=(values:string[])=>values.length===3?'完整备份':values.length===1&&values[0]==='database'?'数据库备份':components(values);
function size(n:number){if(n<1024)return n.toLocaleString()+' B';if(n<1024**2)return (n/1024).toFixed(1)+' KiB';if(n<1024**3)return (n/1024**2).toFixed(1)+' MiB';return (n/1024**3).toFixed(2)+' GiB';}
function Status({status}:{status:string}){return <span className={'maintenance-status maintenance-status-'+status}>{labels[status]||status}</span>;}
function JobProgress({job}:{job:Job}){return <div className="maintenance-progress"><div><strong>{labels[job.kind]} · {components(job.components)}</strong><span>{labels[job.phase]||job.phase} {job.progress}%</span></div><progress aria-label="维护任务进度" max={100} value={job.progress}/><small>{date(job.created_at)} · {labels[job.source||'independent']}</small></div>;}
function Pager({label,page,total,pageSize,onChange,onPageSize,disabled}:{label:string;page:number;total:number;pageSize?:number;onChange:(p:number)=>void;onPageSize:(s:number)=>void;disabled:boolean}){
 const last=Math.max(1,Math.ceil(total/(pageSize??20)));
 return <div className="workspace-pagination" role="navigation" aria-label={label}><button type="button" className="secondary" disabled={disabled||page<=1} onClick={()=>onChange(page-1)}>上一页</button><span>{page} / {last} 页，共 {total} 条</span><button type="button" className="secondary" disabled={disabled||page>=last} onClick={()=>onChange(page+1)}>下一页</button>{pageSize!==undefined&&<PageSizeSelect pageSize={pageSize} onPageSize={onPageSize} disabled={disabled}/>}</div>;
}
type HistoryFilter={from:string;to:string;status:string;kind:string};
const emptyHistory=():HistoryFilter=>({from:'',to:'',status:'',kind:''});
function appendHistory(params:URLSearchParams,prefix:'backup'|'job',filter:HistoryFilter){
 if(filter.from)params.set(prefix+'_date_from',filter.from);
 if(filter.to)params.set(prefix+'_date_to',filter.to);
 if(filter.status)params.set(prefix+'_status',filter.status);
 if(prefix==='job'&&filter.kind)params.set('job_kind',filter.kind);
}
function HistoryFilters({jobs=false,disabled,onApply}:{jobs?:boolean;disabled:boolean;onApply:(value:HistoryFilter)=>void}){
 const [draft,setDraft]=useState(emptyHistory),invalid=invalidDateRange(draft.from,draft.to);
 const set=(key:keyof HistoryFilter,value:string)=>setDraft(previous=>({...previous,[key]:value}));
 return <form aria-label={jobs?'维护任务筛选':'备份历史筛选'} className="admin-filter-form maintenance-history-filters" onSubmit={e=>{e.preventDefault();if(!invalid)onApply(draft);}}>
  <p className="muted">按 UTC 创建日期筛选，列表时间按本机时区显示。无法确认 UTC 创建日期（如目录修改时间或无时区记录）的历史在日期筛选时不计入，重置后仍可查看。</p>
  <div className="admin-filter-fields"><AdminDateRange from={draft.from} to={draft.to} disabled={disabled} onFrom={v=>set('from',v)} onTo={v=>set('to',v)}/>
   {jobs&&<label>任务类型<select value={draft.kind} disabled={disabled} onChange={e=>set('kind',e.target.value)}><option value="">全部</option><option value="backup">备份</option><option value="restore">恢复</option></select></label>}
   <label>{jobs?'任务状态':'清单状态'}<select value={draft.status} disabled={disabled} onChange={e=>set('status',e.target.value)}><option value="">全部</option>{(jobs?['planned','running','completed','failed','cancelled']:['available','invalid']).map(value=><option key={value} value={value}>{labels[value]}</option>)}</select></label></div>
  <ErrorMessage message={invalid?'开始日期不能晚于结束日期':''}/><div className="admin-filter-actions"><button type="submit" disabled={disabled||invalid}>筛选</button><button type="button" className="secondary" disabled={disabled} onClick={()=>{const value=emptyHistory();setDraft(value);onApply(value);}}>重置筛选</button></div>
 </form>;
}
function scheduleValues(s:Schedule){return {enabled:s.enabled,frequency:s.frequency,time:s.time,timezone:s.timezone,weekday:s.weekday,revision:s.revision};}
export default function AdminMaintenance({onDirtyChange,onBusyChange}:{onDirtyChange?:(dirty:boolean)=>void;onBusyChange?:(busy:boolean)=>void}){
 const [pushError,setPushError]=useState(''),[streamRevision,setStreamRevision]=useState(0);
 const [connection,setConnection]=useState<Connection|null>(null),[state,setState]=useState<MaintenanceState|null>(null);
 const [error,setError]=useState(''),[loadError,setLoadError]=useState(''),[notice,setNotice]=useState(''),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
 const [backupPage,setBackupPage]=useState(1),[jobPage,setJobPage]=useState(1),[draft,setDraft]=useState<Schedule|null>(null);
 const [backupPageSize,setBackupPageSize]=usePersistentPageSize('admin-maintenance-backups',20);
 const [jobPageSize,setJobPageSize]=usePersistentPageSize('admin-maintenance-jobs',20);
 const [backupFilter,setBackupFilter]=useState(emptyHistory),[jobFilter,setJobFilter]=useState(emptyHistory);
 const activeRequest=useRef<AbortController|null>(null),pendingRefresh=useRef(false),loadLatest=useRef<()=>void>(()=>{}),[refresh,setRefresh]=useState(0);
 const lastSchedule=useRef<Schedule|null>(null);
 const connected=!!connection?.connected;
 const historySupported=state?.history_filter_version===1;
 const dirty=!!draft&&!!state&&JSON.stringify(scheduleValues(draft))!==JSON.stringify(scheduleValues(state.schedule));
 const conflict=!!draft&&!!state&&draft.revision!==state.schedule.revision;
 useEffect(()=>{onDirtyChange?.(dirty);return()=>onDirtyChange?.(false);},[dirty,onDirtyChange]);
 useEffect(()=>{onBusyChange?.(busy);return()=>onBusyChange?.(false);},[busy,onBusyChange]);
 const load=useCallback(async(force=false)=>{
  if(activeRequest.current&&!force){pendingRefresh.current=true;return;}
  if(force)pendingRefresh.current=false;
  activeRequest.current?.abort();
  const controller=new AbortController();activeRequest.current=controller;
  try{
   const params=new URLSearchParams({backup_page:String(backupPage),job_page:String(jobPage),backup_page_size:String(backupPageSize),job_page_size:String(jobPageSize)});appendHistory(params,'backup',backupFilter);appendHistory(params,'job',jobFilter);
   const value=await request<Connection>(`/admin/maintenance/state?${params}`,'GET',undefined,controller.signal);
   if(controller.signal.aborted)return;
   setConnection(value);setLoadError('');
   if(value.state){
    const bLast=Math.max(1,Math.ceil(value.state.backup_total/(value.state.backup_page_size??20))),jLast=Math.max(1,Math.ceil(value.state.job_total/(value.state.job_page_size??20)));
    if(backupPage>bLast)setBackupPage(bLast);
    if(jobPage>jLast)setJobPage(jLast);
    setState(value.state);
    setDraft(previous=>previous===null?value.state!.schedule:previous);
   }
  }catch(e){
   if(!controller.signal.aborted){
    if(e instanceof ApiError&&[401,403,410,423,428].includes(e.status)){
     pendingRefresh.current=false;setState(null);setDraft(null);lastSchedule.current=null;setConnection(null);
    }else if(!(e instanceof ApiError&&e.status===409))setConnection(previous=>previous?{...previous,connected:false}:null);
    setLoadError((e as Error).message);
   }
  }finally{
   if(activeRequest.current===controller){
    activeRequest.current=null;setLoading(false);
    if(pendingRefresh.current){pendingRefresh.current=false;loadLatest.current();}
   }
  }
 },[backupPage,jobPage,backupPageSize,jobPageSize,backupFilter,jobFilter]);
 loadLatest.current=()=>{if(busy){pendingRefresh.current=true;return;}if(!document.hidden)void load();};
 useEffect(()=>{
  if(busy)return;
  void load(true);
  return()=>{activeRequest.current?.abort();activeRequest.current=null;pendingRefresh.current=false;};
 },[load,busy,refresh]);
 const configured=!!connection?.configured;
 useEffect(()=>{
  if(!configured)return;
  let source:EventSource|undefined,backoff:number|undefined,handshake:number|undefined,attempts=0,stopped=false;
  const delay=[300,900,2000,5000];
  function close(){window.clearTimeout(backoff);window.clearTimeout(handshake);backoff=handshake=undefined;source?.close();source=undefined;}
  function failed(current:EventSource|undefined){
   if(stopped||source!==current)return;
   close();
   if(document.hidden)return;
   if(attempts<delay.length)backoff=window.setTimeout(open,delay[attempts++]);
   else setPushError('实时维护状态连接中断，请手动刷新或重新连接。');
  }
  function open(){
   if(stopped||document.hidden||source)return;
   let stream:EventSource;
   try{stream=new EventSource('/api/v1/admin/maintenance/events');}catch{failed(undefined);return;}
   source=stream;handshake=window.setTimeout(()=>failed(stream),12000);
   stream.addEventListener('ready',()=>{
    if(source!==stream)return;
    window.clearTimeout(handshake);handshake=undefined;setPushError('');loadLatest.current();
   });
   stream.addEventListener('refresh',()=>{if(source===stream)loadLatest.current();});
   stream.addEventListener('maintenance-unavailable',(event:MessageEvent)=>{
    if(source!==stream)return;
    try{
     if([401,403,410,423,428].includes(JSON.parse(event.data)?.status)){
      close();activeRequest.current?.abort();activeRequest.current=null;pendingRefresh.current=false;
      setState(null);setDraft(null);setConnection(null);lastSchedule.current=null;
      setPushError('维护管理权限已变更，请返回或刷新。');return;
     }
    }catch{/* use bounded reconnect for an invalid or transient signal */}
    failed(stream);
   });
   stream.onerror=()=>failed(stream);
  }
  const visibility=()=>{close();if(!document.hidden){attempts=0;open();}};
  open();document.addEventListener('visibilitychange',visibility);
  return()=>{stopped=true;close();document.removeEventListener('visibilitychange',visibility);};
 },[configured,streamRevision]);
 // Adopt a newer schedule only when there are no unsaved local edits.
 useEffect(()=>{
  if(!state)return;
  const previous=lastSchedule.current;
  lastSchedule.current=state.schedule;
  setDraft(value=>!value||previous&&JSON.stringify(scheduleValues(value))===JSON.stringify(scheduleValues(previous))?state.schedule:value);
 },[state?.schedule]);
 async function mutate<T>(operation:()=>Promise<T>,success:(value:T)=>void){
  if(busy||!connected)return;
  activeRequest.current?.abort();activeRequest.current=null;
  setBusy(true);setNotice('');setError('');
  try{const result=await operation();success(result);}
  catch(e){setError((e as Error).message);}
  finally{setBusy(false);setRefresh(n=>n+1);}
 }
 function online(){
  if(!window.confirm('立即创建在线数据库备份？数据库备份不包含实际文件内容。'))return;
  void mutate(()=>request<Job>('/admin/maintenance/backup','POST',{scope:'database'}),()=>{setJobPage(1);setBackupPage(1);setNotice('数据库备份已提交。');});
 }
 function full(){
  if(!window.confirm('申请完整备份？申请不会停止教学服务，须在维护窗口通过独立控制台确认执行。'))return;
  void mutate(()=>request<Job>('/admin/maintenance/backup','POST',{scope:'full'}),()=>{setJobPage(1);setNotice('完整备份申请已创建。');});
 }
 function cancelPlan(){
  if(!state?.plan||!window.confirm('取消待执行的完整备份申请？'))return;
  void mutate(()=>request('/admin/maintenance/plan/cancel','POST',{id:state.plan!.id}),()=>setNotice('完整备份申请已取消。'));
 }
 function saveSchedule(){
  if(!draft||conflict||(!dirty&&!state?.schedule.error))return;
  if(!window.confirm(draft.enabled?'保存定时数据库备份计划？':'保存并停用定时备份？'))return;
  void mutate(()=>request<Schedule>('/admin/maintenance/schedule','PATCH',scheduleValues(draft)),value=>{setDraft(value);lastSchedule.current=value;setState(s=>s?{...s,schedule:value}:s);setNotice('定时备份计划已保存。');});
 }
 const working=!!state?.active.length;
 return <div className="maintenance-workspace">
  <ErrorMessage message={loadError||error||pushError}/>{notice&&<p className="notice" role="status">{notice}</p>}
  <Panel>
   <div className="maintenance-intro"><h2>备份与恢复</h2><button type="button" className="secondary" disabled={busy} onClick={()=>{setRefresh(n=>n+1);if(pushError)setStreamRevision(n=>n+1);}}><RefreshCw size={15}/>刷新</button></div>
   <p className="muted maintenance-description">在此管理日常备份、计划及任务。停机完整备份和选择性恢复由独立维护控制台执行。</p>
   <div className="maintenance-connection" role="status"><span className={'maintenance-dot'+(connected?' connected':'')}/>{loading?'正在连接维护服务…':connected?'维护服务已连接':connection?.configured?'维护服务连接中断':connection?'尚未配置主站维护接入':'无法读取维护服务状态'}</div>
   {!connected&&<p className="muted">{connection?.configured?'请检查维护服务是否运行、内部服务地址和接入凭据。':connection?'部署人员可在 API 和维护服务中设置 MAINTENANCE_API_TOKEN，并配置 MAINTENANCE_INTERNAL_URL。':'请重新查询。'}{state?' 以下保留上次成功查询的记录，连接恢复前不能提交操作。':''}</p>}
   {state&&<div className="workspace-metrics maintenance-metrics"><div><small>可用备份</small><strong>{state.metrics.backup_count}</strong></div><div><small>备份占用空间</small><strong>{size(state.metrics.backup_bytes)}</strong></div><div><small>执行中任务</small><strong>{state.metrics.running}</strong></div><div><small>不可用备份</small><strong>{state.metrics.invalid_count}</strong></div></div>}
  </Panel>
  {!!state?.active.length&&<Panel title="当前维护任务">{state.active.map(job=><JobProgress key={job.id} job={job}/>)}</Panel>}
  <div className="maintenance-grid">
   <Panel title="创建备份">
    <div className="maintenance-option"><DatabaseBackup size={21}/><div><h3>在线数据库备份</h3><p className="muted">使用一致性快照保存数据库。无需停止教学服务，适用于日常保护。</p><button type="button" disabled={!connected||busy||working} onClick={online}>立即备份数据库</button></div></div>
    <div className="maintenance-option"><Archive size={21}/><div><h3>停机完整备份</h3><p className="muted">保存数据库、本地文件和已登记的 S3 对象。先提交申请，再安排维护窗口。</p>{state?.plan?<><Status status="planned"/><p className="muted">申请时间：{date(state.plan.created_at)}</p><div className="maintenance-plan-actions">{connection?.url&&<a className="maintenance-external secondary" href={connection.url} target="_blank" rel="noopener noreferrer"><ExternalLink size={16}/>前往维护控制台确认</a>}<button type="button" className="secondary" disabled={!connected||busy} onClick={cancelPlan}>取消完整备份申请</button></div></>:<button type="button" className="secondary" disabled={!connected||busy} onClick={full}>申请完整备份</button>}</div></div>
   </Panel>
   <Panel title="定时备份">
    {draft&&state?<form className="maintenance-schedule" onSubmit={e=>{e.preventDefault();saveSchedule();}}>
     <div className="maintenance-schedule-heading"><CalendarClock size={20}/><label className="checkbox"><input id="maintenance-schedule-enabled" type="checkbox" checked={draft.enabled} disabled={!connected||busy} onChange={e=>setDraft({...draft,enabled:e.target.checked})}/>启用定时数据库备份</label></div>
     <div className="maintenance-schedule-fields">
      <label>执行周期<select aria-label="执行周期" value={draft.frequency} disabled={!connected||busy} onChange={e=>setDraft({...draft,frequency:e.target.value as Schedule['frequency']})}><option value="daily">每天</option><option value="weekly">每周</option></select></label>
      <label>执行时间<input aria-label="执行时间" type="time" required value={draft.time} disabled={!connected||busy} onChange={e=>setDraft({...draft,time:e.target.value})}/></label>
      {draft.frequency==='weekly'&&<label>执行日期<select aria-label="执行日期" value={draft.weekday} disabled={!connected||busy} onChange={e=>setDraft({...draft,weekday:Number(e.target.value)})}>{weekdayNames.map((name,index)=><option key={index} value={index}>{name}</option>)}</select></label>}
      <label className="maintenance-timezone">时区<input aria-label="时区" required maxLength={80} list="maintenance-timezones" value={draft.timezone} disabled={!connected||busy} onChange={e=>setDraft({...draft,timezone:e.target.value})}/><datalist id="maintenance-timezones">{[...new Set(['UTC','Asia/Shanghai','Asia/Tokyo','Asia/Hong_Kong','Asia/Singapore','Europe/London','America/New_York',Intl.DateTimeFormat().resolvedOptions().timeZone])].map(z=><option key={z} value={z}/>)}</datalist></label>
     </div>
     <p className="muted maintenance-next">已保存计划：{state.schedule.enabled?(state.schedule.frequency==='daily'?'每天':weekdayNames[state.schedule.weekday])+' '+state.schedule.time+'（'+state.schedule.timezone+'）':'已停用'}<br/>下次执行：{state.schedule.next_run_at?date(state.schedule.next_run_at)+'（本机时间）':'—'}</p>
     <p className="muted">服务重启后会补执行一次错过的备份；已有任务执行时会延后。请定期管理备份占用空间。</p>
     {state.schedule.error&&<ErrorMessage message={state.schedule.error}/>}
     {conflict&&<ErrorMessage message="其他管理员已修改计划，请重新加载后再保存。"/>}
     <div className="actions"><button type="submit" disabled={!connected||busy||(!dirty&&!state.schedule.error)||conflict||!draft.time||!draft.timezone.trim()}>保存备份计划</button><button type="button" className="secondary" disabled={busy||!dirty} onClick={()=>setDraft(state.schedule)}>恢复已保存计划</button></div>
    </form>:<p className="muted">连接维护服务后可配置执行周期、时间和时区。</p>}
   </Panel>
  </div>
  <Panel title="备份历史">
   {connected&&!historySupported&&<p className="muted">请更新独立维护服务后使用历史筛选。</p>}<HistoryFilters disabled={busy||!connected||!historySupported} onApply={value=>{setBackupFilter(value);setBackupPage(1);}}/>
   {!state?<Empty>尚未读取备份记录。</Empty>:!state.backups.length?<Empty>暂无备份记录。</Empty>:<><div className="table-scroll admin-records" role="region" aria-label="备份历史表" tabIndex={0}><table className="responsive-record-table" role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader">备份时间 / 编号</th><th role="columnheader">数据范围</th><th role="columnheader">文件数</th><th role="columnheader">大小</th><th role="columnheader">清单状态</th></tr></thead><tbody role="rowgroup">{state.backups.map(b=><tr role="row" key={b.id}><td role="cell" data-label="备份时间 / 编号"><strong>{date(b.created_at)}</strong><small>{b.id}</small>{(b.history_time_source==='directory_mtime'||(!historySupported&&!b.valid))&&<small>目录修改时间（创建时间未知）</small>}</td><td role="cell" data-label="数据范围">{b.valid?scopeName(b.components):'—'}</td><td role="cell" data-label="文件数">{b.valid?b.file_count:'—'}</td><td role="cell" data-label="大小">{b.valid?size(b.bytes):'—'}</td><td role="cell" data-label="清单状态"><Status status={b.valid?'available':'invalid'}/>{b.error&&<small>{b.error}</small>}</td></tr>)}</tbody></table></div><Pager label="备份历史分页" page={backupPage} total={state.backup_total} pageSize={state.backup_page_size} onChange={setBackupPage} onPageSize={size=>{setBackupPageSize(size);setBackupPage(1);}} disabled={busy||!connected}/></>}
  </Panel>
  <Panel title="维护任务记录">
   {connected&&!historySupported&&<p className="muted">请更新独立维护服务后使用历史筛选。</p>}<HistoryFilters jobs disabled={busy||!connected||!historySupported} onApply={value=>{setJobFilter(value);setJobPage(1);}}/>
   {!state?<Empty>尚未读取任务记录。</Empty>:!state.jobs.length?<Empty>暂无维护任务。</Empty>:<><div className="table-scroll admin-records" role="region" aria-label="维护任务表" tabIndex={0}><table className="responsive-record-table" role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader">操作 / 编号</th><th role="columnheader">发起方式</th><th role="columnheader">状态</th><th role="columnheader">进度</th><th role="columnheader">更新时间</th></tr></thead><tbody role="rowgroup">{state.jobs.map(j=><tr role="row" key={j.id}><td role="cell" data-label="操作 / 编号"><strong>{j.kind==='backup'?scopeName(j.components):'恢复 · '+components(j.components)}</strong><small>{j.id}</small>{j.database&&<small>目标数据库：{j.database}</small>}{j.storage&&<small>文件目录：{j.storage}</small>}</td><td role="cell" data-label="发起方式">{labels[j.source||'independent']}</td><td role="cell" data-label="状态"><Status status={j.status}/>{j.error&&<small className="maintenance-job-error">{j.error}</small>}</td><td role="cell" data-label="进度">{j.status==='planned'?'等待确认':j.progress+'%'}{j.status==='running'&&<progress aria-label="任务进度" max={100} value={j.progress}/>}</td><td role="cell" data-label="更新时间">{date(j.updated_at)}<small>创建：{date(j.created_at)}</small></td></tr>)}</tbody></table></div><Pager label="维护任务分页" page={jobPage} total={state.job_total} pageSize={state.job_page_size} onChange={setJobPage} onPageSize={size=>{setJobPageSize(size);setJobPage(1);}} disabled={busy||!connected}/></>}
  </Panel>
  <Panel title="独立维护控制台">
   <p className="muted">完整备份须停止 API、所有本地和远程 Worker 及外部对象存储写入。进入独立控制台后可确认执行完整备份，或选择备份恢复到独立数据库和文件目录。主站停止运行时仍可访问该控制台。</p>
   {connection?.url?<a className="maintenance-external secondary" href={connection.url} target="_blank" rel="noopener noreferrer"><ExternalLink size={16}/>打开独立维护控制台</a>:<p className="muted">尚未设置 MAINTENANCE_URL。可通过部署服务器的维护端口或受保护的管理网络直接访问。</p>}
  </Panel>
 </div>;
}

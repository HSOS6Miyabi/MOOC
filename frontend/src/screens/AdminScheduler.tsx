import {useEffect,useState,useCallback,useRef} from 'react';
import {request,type ApiRequestPath} from '../lib/api';
import {Panel,ErrorMessage} from '../components/ui';
import {AdminList} from '../components/AdminTableTools';
import AdminDateRange,{invalidDateRange} from '../components/AdminDateRange';
import Modal from '../components/Modal';
import AdminReports from './AdminReports';
import './admin-scheduler-history.css';

type Task={task_key:string;scope:string;manageable:boolean;default_interval_seconds:number;interval_seconds:number|null;enabled:boolean;run_requested:boolean;next_run_at:string|null;last_started_at:string|null;last_finished_at:string|null;last_success_at:string|null;last_status:string;run_count:number};
type Run={id:number;started_at:string;finished_at:string;succeeded:boolean};
const names:Record<string,string>={storage_snapshot:'存储容量统计',storage_deduplication:'存储文件去重',teaching_reports:'定期教学报表',asset_retention:'回收站与附件清理',expired_uploads:'过期上传会话清理',storage_deletions:'待删除文件清理',learning_insights:'学情分析扫描',security_maintenance:'安全维护与日志清理',exam_submission:'考试到期自动交卷',job_recovery:'中断任务恢复',mail_delivery:'邮件通知投递',upload_workspaces:'本地上传工作目录清理'};
const scopes:Record<string,string>={media:'媒体工作进程',api:'API 服务',worker:'后台工作进程',api_local:'各 API 实例'};
const statuses:Record<string,string>={never:'尚未执行',running:'正在执行',succeeded:'成功',failed:'失败',interrupted:'执行中断'};
const name=(t:Task)=>names[t.task_key]??t.task_key;
const date=(v:string|null)=>v?new Date(v).toLocaleString('zh-CN'):'—';
const interval=(t:Task)=>t.interval_seconds??t.default_interval_seconds;
const state=(t:Task)=>t.manageable?t.enabled?'enabled':'paused':'protected';

export default function AdminScheduler({showReports,onBusyChange,canManage=true,onOpenBackups}:{
 showReports:boolean;
 canManage?:boolean;
 onBusyChange:(busy:boolean)=>void;
 onOpenBackups?:()=>void;
}){
 const [rows,setRows]=useState<Task[]>([]),[error,setError]=useState(''),[loadError,setLoadError]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[notice,setNotice]=useState(''),[editing,setEditing]=useState<Task|null>(null),[seconds,setSeconds]=useState(''),[history,setHistory]=useState<{task:Task;items:Run[]}|null>(null);
 const [historyFrom,setHistoryFrom]=useState(''),[historyTo,setHistoryTo]=useState('');
 const historyInvalid=invalidDateRange(historyFrom,historyTo);
 const historyRows=historyInvalid?[]:(history?.items??[]).filter(r=>{const time=Date.parse(r.started_at);return (!historyFrom||time>=Date.parse(historyFrom+'T00:00:00Z'))&&(!historyTo||time<Date.parse(historyTo+'T00:00:00Z')+86400000);});
 const clearHistoryDates=()=>{setHistoryFrom('');setHistoryTo('');};
 const active=useRef<AbortController|null>(null);
 const load=useCallback(async()=>{
  if(active.current&&!active.current.signal.aborted)return;
  const ctrl=new AbortController();
  active.current=ctrl;
  try{
   const result=await request<{items:Task[]}>('/admin/scheduled-tasks','GET',undefined,ctrl.signal);
   if(!ctrl.signal.aborted){setRows(result.items);setLoadError('');}
  }catch(e){
   if(!ctrl.signal.aborted)setLoadError((e as Error).message);
  }finally{
   if(active.current===ctrl)active.current=null;
   if(!ctrl.signal.aborted)setLoading(false);
  }
 },[]);
 useEffect(()=>{
  if(busy)return;
  const update=(event:Event)=>{
   if((event as CustomEvent<{topic?:string}>).detail?.topic==='admin_scheduler'){
    active.current?.abort();
    void load();
   }
  };
  void load();
  window.addEventListener('smartcourse-site-updated',update);
  return()=>{window.removeEventListener('smartcourse-site-updated',update);active.current?.abort();};
 },[load,busy]);
 useEffect(()=>{onBusyChange(busy);return()=>onBusyChange(false);},[busy,onBusyChange]);
 async function change(t:Task,body:object,message:string){if(busy)return;setBusy(true);setError('');setNotice('');try{await request(('/admin/scheduled-tasks/'+t.task_key) as ApiRequestPath,'PATCH',body);setNotice(message);setEditing(null);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 async function runs(t:Task){clearHistoryDates();setBusy(true);setError('');try{const r=await request<{items:Run[]}>(('/admin/scheduled-tasks/'+t.task_key+'/runs') as ApiRequestPath);setHistory({task:t,items:r.items});}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 return <><Panel title="定时任务管理"><div className="section-actions"><p className="muted">管理系统维护任务的执行周期。暂停仅影响后续执行；受保护的任务继续按系统规定的频率运行。</p><button className="secondary" type="button" disabled={busy} onClick={()=>void load()}>刷新</button></div><ErrorMessage message={loadError||error}/>{notice&&<p className="notice" role="status">{notice}</p>}<div className="admin-scheduler-summary">{[{label:'任务总数',value:rows.length},{label:'已暂停',value:rows.filter(t=>!t.enabled).length},{label:'正在执行',value:rows.filter(t=>t.last_status==='running').length},{label:'最近失败或中断',value:rows.filter(t=>['failed','interrupted'].includes(t.last_status)).length}].map(m=><div key={m.label}><small>{m.label}</small><strong>{m.value}</strong></div>)}</div>{loading?<p role="status">正在读取定时任务…</p>:<AdminList name="scheduled-tasks" label="系统定时任务" regionClassName="admin-scheduler-records" rows={rows} rowKey={t=>t.task_key} disabled={busy} columns={[{id:'name',label:'任务名称',value:name,search:t=>name(t)+' '+t.task_key,fixed:true},{id:'scope',label:'执行位置',value:t=>scopes[t.scope]??t.scope},{id:'enabled',label:'调度状态',value:t=>!t.manageable?'系统保护':t.enabled?'已启用':'已暂停'},{id:'interval',label:'执行间隔',value:interval},{id:'status',label:'最近结果',value:t=>statuses[t.last_status]??t.last_status},{id:'last',label:'最近执行',value:t=>['running','interrupted'].includes(t.last_status)?t.last_started_at:t.last_finished_at},{id:'next',label:'下次执行',value:t=>t.next_run_at},{id:'actions',label:'操作',fixed:true}]} filters={[{id:'enabled',label:'调度状态',options:{enabled:'已启用',paused:'已暂停',protected:'系统保护'},value:state},{id:'scope',label:'执行位置',options:scopes,value:t=>t.scope},{id:'result',label:'执行结果',options:statuses,value:t=>t.last_status}]} renderRow={t=><><td data-label="任务名称"><strong>{name(t)}</strong></td><td data-label="执行位置">{scopes[t.scope]??t.scope}</td><td data-label="调度状态">{!t.manageable?'系统保护':t.enabled?'已启用':'已暂停'}{t.run_requested&&<small>等待执行</small>}</td><td data-label="执行间隔">{interval(t)} 秒</td><td data-label="最近结果">{statuses[t.last_status]??t.last_status}</td><td data-label="最近执行">{date(['running','interrupted'].includes(t.last_status)?t.last_started_at:t.last_finished_at)}{t.last_success_at&&<small>最近成功：{date(t.last_success_at)}</small>}</td><td data-label="下次执行">{!t.manageable?'系统自动调度':!t.enabled?'—':t.run_requested?'等待执行':t.last_status==='running'?'执行结束后计算':date(t.next_run_at)}</td><td data-label="操作">{t.manageable?<div className="actions">{canManage&&<><button type="button" className="text-button" disabled={busy} onClick={()=>{if(t.enabled&&!window.confirm('暂停“'+name(t)+'”？已开始的任务会继续执行。'))return;void change(t,{enabled:!t.enabled},t.enabled?'已暂停任务。':'已恢复任务。');}}>{t.enabled?'暂停':'恢复'}</button><button type="button" className="text-button" disabled={busy||!t.enabled||t.run_requested} onClick={()=>void change(t,{run_now:true},'已请求执行，等待后台服务处理。')}>立即执行</button><button type="button" className="text-button" disabled={busy} onClick={()=>{setEditing(t);setSeconds(String(interval(t)));}}>执行间隔</button></>}<button type="button" className="text-button" disabled={busy} onClick={()=>void runs(t)}>执行历史</button></div>:<span className="muted">系统自动维护</span>}</td></>}/>}</Panel>
 {onOpenBackups&&<Panel title="数据库定时备份"><div className="section-actions"><p className="muted">由独立维护服务执行，计划与历史统一在备份与恢复页面管理，主站停机时仍可执行。</p><button type="button" className="secondary" disabled={busy} onClick={onOpenBackups}>管理备份计划</button></div></Panel>}
 {showReports&&<AdminReports schedulesOnly/>}
 {editing&&<Modal title="设置执行间隔" onDismiss={()=>{if(!busy)setEditing(null);}}><div className="dialog"><h2>设置执行间隔</h2><p>{name(editing)}</p><ErrorMessage message={error}/><form onSubmit={e=>{e.preventDefault();void change(editing,{interval_seconds:Number(seconds)},'执行间隔已保存。');}}><label>执行间隔（秒）<input type="number" min={1} max={86400} required value={seconds} onChange={e=>setSeconds(e.target.value)}/></label><div className="actions"><button type="submit" disabled={busy}>保存</button><button type="button" className="secondary" disabled={busy} onClick={()=>void change(editing,{reset_interval:true},'已恢复默认间隔。')}>恢复默认</button><button type="button" className="secondary" disabled={busy} onClick={()=>setEditing(null)}>取消</button></div></form></div></Modal>}
 {history&&<Modal title="执行历史" className="scheduler-history-modal" onDismiss={()=>setHistory(null)}><div className="dialog"><div className="scheduler-history-body"><h2>{name(history.task)} · 执行历史</h2><p className="muted">最多加载最近 100 次已结束的执行记录，筛选仅作用于这些已加载的记录。按 UTC 开始日期筛选，列表时间按本机时区显示。</p><ErrorMessage message={historyInvalid?'开始日期不能晚于结束日期':''}/><AdminList name="scheduled-task-runs" label="执行历史" rows={historyRows} extraFilters={<AdminDateRange from={historyFrom} to={historyTo} onFrom={setHistoryFrom} onTo={setHistoryTo}/>} onResetExtraFilters={clearHistoryDates} pageResetKey={historyFrom+'/'+historyTo} rowKey={r=>String(r.id)} columns={[{id:'started',label:'开始时间',value:r=>r.started_at,fixed:true},{id:'finished',label:'结束时间',value:r=>r.finished_at},{id:'result',label:'执行结果',value:r=>r.succeeded?'成功':'失败'}]} filters={[{id:'result',label:'执行结果',ariaLabel:'执行历史结果',options:{success:'成功',failed:'失败'},value:r=>r.succeeded?'success':'failed'}]} renderRow={r=><><td data-label="开始时间">{date(r.started_at)}</td><td data-label="结束时间">{date(r.finished_at)}</td><td data-label="执行结果">{r.succeeded?'成功':'失败'}</td></>}/></div><div className="scheduler-history-footer"><button type="button" className="secondary" onClick={()=>setHistory(null)}>关闭</button></div></div></Modal>}</>;
}

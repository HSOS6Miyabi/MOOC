import {useCallback,useEffect,useMemo,useRef,useState,type Dispatch,type SetStateAction} from 'react';
import {CalendarDays,RefreshCw,ArrowRight,Search,Download,ListFilter} from 'lucide-react';
import {ApiError,request} from '../lib/api';
import {LatestRequest} from '../lib/latestRequest';
import {usePersistentPageSize} from '../lib/usePersistentPageSize';
import {PageSizeSelect} from '../components/AdminTableTools';
import {useBranding} from '../lib/branding';
import {withRequestTimeout} from '../lib/requestTimeout';
import {coalesceWorkspaceRefresh,subscribeWorkspaceRefresh} from '../lib/workspaceRefresh';
import {PageHeading,Panel,Empty,ErrorMessage,Tabs} from '../components/ui';
import {actionable,calendarCount,calendarFile,sortTasks,displayDate,taskSchedule,modeLabels,roleLabels,statusLabels,taskStatus,time,type WorkspaceClass,type WorkspaceData,type WorkspacePreferences} from '../lib/taskWorkspace';

import type {WorkspaceDestination} from '../lib/workspaceRoute';
export type {WorkspaceDestination} from '../lib/workspaceRoute';
export default function TaskWorkspace({onOpen,preferences,setPreferences}:{onOpen:(classroom:WorkspaceClass,destination:WorkspaceDestination)=>void;preferences:WorkspacePreferences;setPreferences:Dispatch<SetStateAction<WorkspacePreferences>>}){
 const {branding}=useBranding();
 const [data,setData]=useState<WorkspaceData|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[refreshing,setRefreshing]=useState(false);
 const [liveUnavailable,setLiveUnavailable]=useState(false);
 const requestGate=useRef(new LatestRequest());
 const updates=useRef<ReturnType<typeof coalesceWorkspaceRefresh>|null>(null);
 const {search,classId,role,mode,status,page,advanced,section}=preferences;
 const [pageSize,setPageSize]=usePersistentPageSize('task-workspace',20);
 function update(change:Partial<WorkspacePreferences>,resetPage=true){setPreferences(current=>({...current,...(resetPage?{page:1}:{}),...change}));}
 const [clock,setClock]=useState(Date.now),[offset,setOffset]=useState(0);
 const load=useCallback(async(quiet=false)=>{
  const gate=requestGate.current,controller=gate.begin();
  setRefreshing(true);setError('');
  if(!quiet){setLoading(true);setData(null);}
  try{
   const value=await withRequestTimeout(signal=>request<WorkspaceData>('/workspace/tasks','GET',undefined,signal),{signal:controller.signal,message:'读取教学事务超时，请重试。'});
   if(!gate.isCurrent(controller))return;
   const current=Date.now();setOffset((time(value.server_time)??current)-current);setClock(current);setData(value);setPreferences(previous=>previous.classId&&!value.classes.some(c=>c.id===previous.classId)?{...previous,classId:'',page:1}:previous);
  }catch(e){
   if(!gate.isCurrent(controller))return;
   setError((e as Error).message);
   if(e instanceof ApiError&&[401,403,404,423].includes(e.status))setData(null);
  }finally{
   if(gate.isCurrent(controller)){gate.cancel();setLoading(false);setRefreshing(false);updates.current?.flush();}
  }
 },[setPreferences]);
 useEffect(()=>{
  const queue=coalesceWorkspaceRefresh(()=>load(true),()=>!!requestGate.current.current());
  updates.current=queue;
  setLiveUnavailable(false);
  const stop=subscribeWorkspaceRefresh('/workspace/tasks/events',{
   onInitialRead:()=>void load(),onRefresh:queue.request,onReady:()=>setLiveUnavailable(false),onUnavailable:()=>setLiveUnavailable(true),
   onSessionEnd:()=>{
    queue.stop();requestGate.current.cancel();setData(null);setLoading(false);setRefreshing(false);setLiveUnavailable(false);
    setError('当前会话或访问权限已变更，请重新进入事务中心。');
   },
  });
  return()=>{stop();queue.stop();if(updates.current===queue)updates.current=null;requestGate.current.cancel();};
 },[load]);
 useEffect(()=>{const timer=window.setInterval(()=>setClock(Date.now()),15000);return ()=>window.clearInterval(timer);},[]);
 const now=clock+offset;
 const classes=useMemo(()=>new Map((data?.classes??[]).map(c=>[c.id,c])),[data]);
 const classMatches=(c:WorkspaceClass)=> (!classId||c.id===classId)&&(!role||(role==='student'?c.my_role==='student':c.my_role!=='student'));
 const needle=search.trim().toLocaleLowerCase();
 const matches=(text:string)=>!needle||text.toLocaleLowerCase().includes(needle);
 const scopedClasses=(data?.classes??[]).filter(classMatches);
 const classNotices=scopedClasses.filter(c=>matches(c.name)&&(c.pending_members>0||c.pending_alerts>0));
 const noticeCount=scopedClasses.reduce((n,c)=>n+c.pending_members+c.pending_alerts,0);
 const filterCount=[classId,role,...(section==='tasks'?[mode,status]:[])].filter(Boolean).length;
 const scopedTasks=useMemo(()=>(data?.items??[]).filter(t=>{const c=classes.get(t.class_id);return !!c&&classMatches(c)&&(!mode||t.mode===mode)&&matches(t.title+' '+c.name);}),[data,classes,classId,role,mode,needle]);
 const filtered=useMemo(()=>sortTasks(scopedTasks.filter(t=>{if(!status)return true;const s=taskStatus(t,now);return status==='actionable'?actionable(s):status==='completed'?['submitted','graded','closed'].includes(s):s===status;}),now),[scopedTasks,status,now]);
 const pages=Math.max(1,Math.ceil(filtered.length/pageSize));
 const visiblePage=Math.min(page,pages);
 useEffect(()=>{if(data&&page!==visiblePage)setPreferences(current=>({...current,page:visiblePage}));},[data,page,visiblePage,setPreferences]);
 const eventCount=useMemo(()=>section==='tasks'?calendarCount(filtered,now):0,[section,filtered,now]);
 function download(){
  const calendar=calendarFile(filtered,data?.classes??[],now);
  const url=URL.createObjectURL(new Blob([calendar.content],{type:'text/calendar;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download=(branding.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').trim()||'课程平台')+'-教学日程.ics';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
 const dueSoon=scopedTasks.filter(t=>{const {start,close,end}=taskSchedule(t);const deadlines=[close!==null&&(start===null||close>start)?close:null,end,t.my_role==='student'?time(t.working_deadline):null];return t.published&&t.roster_eligible!==false&&!['submitted','graded','closed','missed','finalizing'].includes(taskStatus(t,now))&&deadlines.some(deadline=>deadline!==null&&deadline>now&&deadline-now<=7*86400000);}).length;
 return <div className="task-workspace">
  <PageHeading eyebrow="WORKSPACE" title="事务中心" description="查看学习进度、教学待办及截止时间。"><button type="button" className="secondary" disabled={loading||refreshing} aria-busy={refreshing} onClick={()=>void load()}><RefreshCw size={16}/>刷新</button></PageHeading>
  <ErrorMessage message={error}/>{liveUnavailable&&<p className="muted" role="status">实时更新暂不可用，可手动刷新。</p>}
  {loading?<Panel><p role="status">正在加载教学事务…</p></Panel>:!data?<Panel><Empty>暂时无法读取教学事务，请刷新重试。</Empty></Panel>:<>
   <div className="course-metric-grid">
    {[['进行中的教学班',scopedClasses.length],['待完成或处理',scopedTasks.filter(t=>actionable(taskStatus(t,now))).length],['七天内截止',dueSoon],['待办通知',noticeCount]].map(([label,count])=><div className="course-metric" key={label}><span>{label}</span><strong>{count}</strong></div>)}
   </div>
   <Tabs value={section} onChange={value=>update({section:value==='notices'?'notices':'tasks'})} tabs={[{id:'tasks',label:'任务清单'},{id:'notices',label:'班级通知（'+noticeCount+'）'}]}/>
   <Panel title={section==='tasks'?'作业、实验与考试':'班级待办通知'}>
    <div className="task-toolbar">
     <div className="task-search"><Search size={17}/><input aria-label="搜索事务" placeholder={section==='tasks'?'任务名称或教学班':'教学班名称'} value={search} onChange={e=>update({search:e.target.value})}/></div>
     <div className="task-toolbar-actions">
      <button type="button" className="secondary" aria-expanded={advanced} aria-controls={advanced?'workspace-filters':undefined} onClick={()=>update({advanced:!advanced},false)}><ListFilter size={16}/>{advanced?'收起筛选':'更多筛选'}{filterCount>0?'（'+filterCount+'）':''}</button>
      {section==='tasks'&&<button type="button" className="secondary" disabled={!eventCount} onClick={download} title="导出当前筛选结果中尚未到达的开放、截止及个人作答时间"><Download size={16}/>导出日历（{eventCount}）</button>}
      {(search||filterCount>0)&&<button type="button" className="secondary" onClick={()=>update({search:'',classId:'',role:'',mode:'',status:''})}>清除筛选</button>}
     </div>
    </div>
    {advanced&&<div className="task-filters" id="workspace-filters">
     <label>教学班<select value={classId} onChange={e=>update({classId:e.target.value})}><option value="">全部教学班</option>{data.classes.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
     <label>班级身份<select value={role} onChange={e=>update({role:e.target.value})}><option value="">全部身份</option><option value="student">学习事务</option><option value="teacher">教学管理</option></select></label>
     {section==='tasks'&&<><label>任务类型<select value={mode} onChange={e=>update({mode:e.target.value})}><option value="">全部类型</option>{Object.entries(modeLabels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
     <label>任务状态<select value={status} onChange={e=>update({status:e.target.value})}><option value="">全部状态</option><option value="actionable">待完成或处理</option><option value="completed">已提交、已评分或结束</option>{Object.entries(statusLabels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label></>}
    </div>}
    {section==='notices'?<>
     <p className="muted task-list-summary" role="status">共 {classNotices.reduce((n,c)=>n+c.pending_members+c.pending_alerts,0)} 项待办通知</p>
     {classNotices.length===0?<Empty>当前筛选条件下没有待办通知。</Empty>:<div className="task-notice-list">{classNotices.map(c=><div className="task-notice" key={c.id}><div><strong>{c.name}</strong><small>{roleLabels[c.my_role]}</small></div><div className="task-actions">{c.pending_members>0&&<button className="secondary" onClick={()=>onOpen(c,{tab:'members'})}>入班申请 {c.pending_members}</button>}{c.pending_alerts>0&&<button className="secondary" onClick={()=>onOpen(c,{tab:'insights',insightsTab:'alerts'})}>{c.my_role==='student'?'未确认预警':'待处理预警'} {c.pending_alerts}</button>}</div></div>)}</div>}
    </>:<>
    <div className="task-list-heading"><span className="muted" role="status">共 {filtered.length} 项事务</span><span className="muted"><CalendarDays size={15}/> 本地时间</span></div>
    {filtered.length===0?<Empty>当前筛选条件下没有事务。</Empty>:<div className="task-list">{filtered.slice((visiblePage-1)*pageSize,visiblePage*pageSize).map(t=>{
     const c=classes.get(t.class_id)!;const s=taskStatus(t,now),schedule=taskSchedule(t),secureStart=time(t.secure_starts_at),secureEnd=time(t.secure_ends_at);
     return <article className="task-row" key={t.id}><div className="task-info"><div className="task-tags"><span>{modeLabels[t.mode]}</span><span>{roleLabels[t.my_role]}</span><span className={'task-status task-status-'+s}>{statusLabels[s]}</span></div><h3>{t.title}</h3><p>{c.name}</p></div>
      <dl className="task-dates"><div><dt>{schedule.start!==null&&schedule.start===secureStart?'安全考试开始':'开放时间'}</dt><dd>{displayDate(schedule.start)}</dd></div>{(schedule.close===null||schedule.start===null||schedule.close>schedule.start)&&<div><dt>{schedule.close!==null&&schedule.close===secureEnd?'安全考试截止':'正常截止'}</dt><dd>{displayDate(schedule.close)}</dd></div>}{t.allow_late&&schedule.end!==null&&schedule.end!==schedule.close&&<div><dt>{schedule.end===secureEnd?'安全考试截止':'迟交截止'}</dt><dd>{displayDate(schedule.end)}</dd></div>}{t.my_role==='student'&&t.working_deadline&&<div><dt>本次作答截止</dt><dd>{displayDate(t.working_deadline)}</dd></div>}</dl>
      <div className="task-result">{t.my_role==='student'?<><span>已作答 {t.attempt_count}/{t.max_attempts} 次</span><span>已提交 {t.submitted_count} 次</span></>:<><span>提交学生 {t.submitted_students} 人</span><span>待完成评分 {t.pending_grading} 份</span></>}<button type="button" className="secondary" onClick={()=>onOpen(c,{tab:'assessments',assessmentId:t.id})}>查看任务 <ArrowRight size={15}/></button></div>
     </article>;
    })}</div>}
    <nav className="workspace-pagination task-pagination" aria-label="任务分页"><button type="button" className="secondary" disabled={visiblePage<=1} onClick={()=>update({page:visiblePage-1},false)}>上一页</button><span aria-live="polite">第 {visiblePage} / {pages} 页</span><button type="button" className="secondary" disabled={visiblePage>=pages} onClick={()=>update({page:visiblePage+1},false)}>下一页</button><PageSizeSelect pageSize={pageSize} onPageSize={size=>{setPageSize(size);update({page:1},false);}}/></nav>
     <p className="muted task-help">日历包含当前筛选结果中尚未到达的开放、正常截止、迟交截止、安全考试及个人作答截止时间，可导入常用日历应用。</p>
    </>}
    <p className="muted task-help">更新于 {displayDate(data.server_time)} · 已归档的教学班不计入事务。</p>
   </Panel>
  </>}
 </div>;
}

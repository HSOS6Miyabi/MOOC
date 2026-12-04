import {useEffect,useMemo,useState} from 'react';
import {CalendarDays,RefreshCw,ArrowRight,Search,Download} from 'lucide-react';
import {request} from '../lib/api';
import {PageHeading,Panel,Empty,ErrorMessage} from '../components/ui';
import {actionable,calendarFile,compareTasks,displayDate,effectiveEnd,modeLabels,roleLabels,statusLabels,taskStatus,time,type WorkspaceClass,type WorkspaceData} from '../lib/taskWorkspace';

export type WorkspaceDestination={tab:string;assessmentId?:string};
export default function TaskWorkspace({onOpen}:{onOpen:(classroom:WorkspaceClass,destination:WorkspaceDestination)=>void}){
 const [data,setData]=useState<WorkspaceData|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[revision,setRevision]=useState(0);
 const [search,setSearch]=useState(''),[classId,setClassId]=useState(''),[role,setRole]=useState(''),[mode,setMode]=useState(''),[status,setStatus]=useState(''),[page,setPage]=useState(1);
 const [clock,setClock]=useState(Date.now),[offset,setOffset]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();
  setLoading(true);setError('');setData(null);
  void request<WorkspaceData>('/workspace/tasks','GET',undefined,controller.signal).then(value=>{
   if(controller.signal.aborted)return;
   const current=Date.now();setOffset((time(value.server_time)??current)-current);setClock(current);setData(value);
  }).catch(e=>{if(!controller.signal.aborted)setError(e.message);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return ()=>controller.abort();
 },[revision]);
 useEffect(()=>{const timer=window.setInterval(()=>setClock(Date.now()),15000);return ()=>window.clearInterval(timer);},[]);
 useEffect(()=>setPage(1),[search,classId,role,mode,status]);
 const now=clock+offset;
 const classes=useMemo(()=>new Map((data?.classes??[]).map(c=>[c.id,c])),[data]);
 const classMatches=(c:WorkspaceClass)=> (!classId||c.id===classId)&&(!role||(role==='student'?c.my_role==='student':c.my_role!=='student'));
 const needle=search.trim().toLocaleLowerCase();
 const matches=(text:string)=>!needle||text.toLocaleLowerCase().includes(needle);
 const scopedClasses=(data?.classes??[]).filter(classMatches);
 const classNotices=scopedClasses.filter(c=>matches(c.name)&&(c.pending_members>0||c.pending_alerts>0));
 const scopedTasks=(data?.items??[]).filter(t=>{const c=classes.get(t.class_id);return !!c&&classMatches(c)&&(!mode||t.mode===mode)&&matches(t.title+' '+c.name);});
 const filtered=scopedTasks.filter(t=>{const s=taskStatus(t,now);return !status||(status==='actionable'?actionable(s):status==='completed'?['submitted','graded','closed'].includes(s):s===status);}).sort((a,b)=>compareTasks(a,b,now));
 const visiblePage=Math.min(page,Math.max(1,Math.ceil(filtered.length/20)));
 const calendar=useMemo(()=>calendarFile(filtered,data?.classes??[],now),[filtered,data,now]);
 function download(){
  const url=URL.createObjectURL(new Blob([calendar.content],{type:'text/calendar;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download='SmartCourse-教学日程.ics';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
 const dueSoon=scopedTasks.filter(t=>{const deadlines=[time(t.closes_at),effectiveEnd(t),t.my_role==='student'?time(t.working_deadline):null];return t.published&&!['submitted','graded','closed','missed','finalizing'].includes(taskStatus(t,now))&&deadlines.some(end=>end!==null&&end>now&&end-now<=7*86400000);}).length;
 return <div className="task-workspace">
  <PageHeading eyebrow="WORKSPACE" title="事务中心" description="统一查看进行中的教学班、作业考试、截止时间及待处理事项。"><button type="button" className="secondary" disabled={loading} onClick={()=>setRevision(v=>v+1)}><RefreshCw size={16}/>刷新</button></PageHeading>
  <ErrorMessage message={error}/>
  {loading?<Panel><p role="status">正在加载教学事务…</p></Panel>:!data?<Panel><Empty>暂时无法读取教学事务，请刷新重试。</Empty></Panel>:<>
   <div className="course-metric-grid">
    {[['进行中的教学班',scopedClasses.length],['待完成或处理',scopedTasks.filter(t=>actionable(taskStatus(t,now))).length],['七天内截止',dueSoon],['待办通知',scopedClasses.reduce((n,c)=>n+c.pending_members+c.pending_alerts,0)]].map(([label,count])=><div className="course-metric" key={label}><span>{label}</span><strong>{count}</strong></div>)}
   </div>
   <Panel title="筛选事务">
    <div className="task-filters">
     <label>搜索<div className="task-search"><Search size={17}/><input aria-label="搜索事务" placeholder="任务名称或教学班" value={search} onChange={e=>setSearch(e.target.value)}/></div></label>
     <label>教学班<select value={classId} onChange={e=>setClassId(e.target.value)}><option value="">全部教学班</option>{data.classes.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
     <label>班级身份<select value={role} onChange={e=>setRole(e.target.value)}><option value="">全部身份</option><option value="student">学习事务</option><option value="teacher">教学管理</option></select></label>
     <label>任务类型<select value={mode} onChange={e=>setMode(e.target.value)}><option value="">全部类型</option>{Object.entries(modeLabels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
     <label>任务状态<select value={status} onChange={e=>setStatus(e.target.value)}><option value="">全部状态</option><option value="actionable">待完成或处理</option><option value="completed">已提交、已评分或结束</option>{Object.entries(statusLabels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
    </div>
    <div className="task-filter-actions"><button type="button" className="secondary" onClick={()=>{setSearch('');setClassId('');setRole('');setMode('');setStatus('');}}>清除筛选</button><button type="button" className="secondary" disabled={!calendar.count} onClick={download}><Download size={16}/>导出日历（{calendar.count}）</button></div>
    <p className="muted task-help">日历文件包含当前筛选结果中尚未到达的开放、正常截止、迟交截止和个人作答截止时间，可导入常用日历应用。已归档的教学班不计入事务。</p>
   </Panel>
   {classNotices.length>0&&<Panel title="班级待办通知"><div className="task-notice-list">{classNotices.map(c=><div className="task-notice" key={c.id}><div><strong>{c.name}</strong><small>{roleLabels[c.my_role]}</small></div><div className="task-actions">{c.pending_members>0&&<button className="secondary" onClick={()=>onOpen(c,{tab:'members'})}>入班申请 {c.pending_members}</button>}{c.pending_alerts>0&&<button className="secondary" onClick={()=>onOpen(c,{tab:'insights'})}>{c.my_role==='student'?'未确认预警':'待处理预警'} {c.pending_alerts}</button>}</div></div>)}</div></Panel>}
   <Panel title="作业、实验与考试">
    <div className="task-list-heading"><span className="muted" role="status">共 {filtered.length} 项事务 · 更新于 {displayDate(data.server_time)}</span><span className="muted"><CalendarDays size={15}/> 时间按本地时区显示</span></div>
    {filtered.length===0?<Empty>当前筛选条件下没有事务。</Empty>:<div className="task-list">{filtered.slice((visiblePage-1)*20,visiblePage*20).map(t=>{
     const c=classes.get(t.class_id)!;const s=taskStatus(t,now);
     return <article className="task-row" key={t.id}><div className="task-info"><div className="task-tags"><span>{modeLabels[t.mode]}</span><span>{roleLabels[t.my_role]}</span><span className={'task-status task-status-'+s}>{statusLabels[s]}</span></div><h3>{t.title}</h3><p>{c.name}</p></div>
      <dl className="task-dates"><div><dt>开放时间</dt><dd>{displayDate(t.opens_at)}</dd></div><div><dt>正常截止</dt><dd>{displayDate(t.closes_at)}</dd></div>{t.allow_late&&t.late_until&&<div><dt>迟交截止</dt><dd>{displayDate(t.late_until)}</dd></div>}{t.my_role==='student'&&t.working_deadline&&<div><dt>本次作答截止</dt><dd>{displayDate(t.working_deadline)}</dd></div>}</dl>
      <div className="task-result">{t.my_role==='student'?<><span>已作答 {t.attempt_count}/{t.max_attempts} 次</span><span>已提交 {t.submitted_count} 次</span></>:<><span>提交学生 {t.submitted_students} 人</span><span>待完成评分 {t.pending_grading} 份</span></>}<button type="button" className="secondary" onClick={()=>onOpen(c,{tab:'assessments',assessmentId:t.id})}>查看任务 <ArrowRight size={15}/></button></div>
     </article>;
    })}</div>}
    {filtered.length>20&&<div className="task-pagination"><button className="secondary" disabled={visiblePage<=1} onClick={()=>setPage(visiblePage-1)}>上一页</button><span>第 {visiblePage} / {Math.ceil(filtered.length/20)} 页</span><button className="secondary" disabled={visiblePage*20>=filtered.length} onClick={()=>setPage(visiblePage+1)}>下一页</button></div>}
   </Panel>
  </>}
 </div>;
}

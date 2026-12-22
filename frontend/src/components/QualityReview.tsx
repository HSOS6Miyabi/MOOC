import {effectiveEffort,ReasoningEffortControl,ReasoningDisclosure,ThinkingStatus,type ReasoningEffort} from './AiReasoning';
import {useEffect,useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {normalizeQualityBudget} from '../lib/qualityReview';
import {useNavigationProtection} from '../lib/navigationGuard';
import {request} from '../lib/api';
import {terminalJob,waitForJobEvents} from '../lib/jobStatus';
import {ErrorMessage} from './ui';

export default function QualityReview({attemptId,questionId,onApplied}:{attemptId:string;questionId:string;onApplied?:()=>void|Promise<void>}){
 const [open,setOpen]=useState(false),[rounds,setRounds]=useState(1),[maxCalls,setMaxCalls]=useState(20),[guidelines,setGuidelines]=useState(''),[dimensions,setDimensions]=useState([{name:'代码正确性',max:45},{name:'代码逻辑',max:40},{name:'代码风格',max:15}]),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[weight,setWeight]=useState(20);
 const [effort,setEffort]=useState<ReasoningEffort>('off'),[submitting,setSubmitting]=useState(false),[gradeRefreshPending,setGradeRefreshPending]=useState(false),[gradeError,setGradeError]=useState('');
 const [streamError,setStreamError]=useState(''),[streamRevision,setStreamRevision]=useState(0);
 const writeLock=useRef(false),client=useQueryClient();
 const queryKey=['quality-review',attemptId,questionId];
 const path=`/attempts/${attemptId}/quality` as const;
 type ReviewData={reports:any[];jobs:any[];max_calls_cap:number;reasoning_efforts?:ReasoningEffort[]};
 const history=useQuery({
  queryKey,
  queryFn:({signal})=>request<ReviewData>(`${path}?${new URLSearchParams({question_id:questionId})}`,'GET',undefined,signal),
  enabled:open&&!busy,retry:false,gcTime:0,
  refetchOnWindowFocus:true
 });
 const data=history.data;
 const {rounds:effectiveRounds,maxCalls:effectiveCalls,cap:maxCallsCap}=normalizeQualityBudget(rounds,maxCalls,data?.max_calls_cap);
 useEffect(()=>{if(data){setRounds(effectiveRounds);setMaxCalls(effectiveCalls);}},[data,effectiveRounds,effectiveCalls]);
 useEffect(()=>{if(!open)return;return()=>{void client.cancelQueries({queryKey:['quality-review',attemptId,questionId],exact:true});};},[open,attemptId,questionId,client]);
 useNavigationProtection(false,'',busy);
 const ready=!!data&&!history.isError&&!busy;
 const canWrite=ready&&!history.isFetching;
 const dimensionTotal=dimensions.reduce((sum,d)=>sum+d.max,0);
 const validDimensions=Math.abs(dimensionTotal-100)<0.001&&dimensions.every(d=>Number.isFinite(d.max)&&d.max>0&&d.max<=100);
 const jobs=data?.jobs??[],reports=data?.reports??[];
 const running=jobs.some(job=>['queued','running'].includes(job.status));
 const activeId=jobs.slice(0,5).find(job=>typeof job.id==='string'&&['queued','running'].includes(job.status))?.id;
 useEffect(()=>{
  setStreamError('');
  if(!open||history.isError||!activeId)return;
  const controller=new AbortController(),key=['quality-review',attemptId,questionId];
  void waitForJobEvents(`/jobs/${activeId}`,{signal:controller.signal,onValue:job=>{
   if(terminalJob(job.status))return;
   client.setQueryData<ReviewData>(key,current=>{
    if(!current||!current.jobs.some(item=>item.id===activeId&&['queued','running'].includes(item.status)&&item.status!==job.status))return current;
    return {...current,jobs:current.jobs.map(item=>item.id===activeId?{...item,status:job.status}:item)};
   });
  }}).then(()=>{
   // A fetch already in flight can contain a pre-completion snapshot.
   // Replace it once on the terminal event instead of reusing its promise.
   if(!controller.signal.aborted)void client.invalidateQueries({queryKey:key,exact:true},{cancelRefetch:true});
  }).catch(e=>{if(!controller.signal.aborted)setStreamError((e as Error).message);});
  return()=>controller.abort();
 },[open,history.isError,activeId,attemptId,questionId,client,streamRevision]);
 async function mutate(action:()=>Promise<void>){
  if(writeLock.current)return;
  writeLock.current=true;setBusy(true);setError('');setNotice('');
  try{await client.cancelQueries({queryKey,exact:true});await action();}
  catch(e){setError((e as Error).message);}
  finally{writeLock.current=false;setBusy(false);}
 }
 async function refreshHistory(){
  await history.refetch({cancelRefetch:false});
 }
 async function submitReview(){
  if(!canWrite||running||!validDimensions)return;
  await mutate(async()=>{
   setSubmitting(true);
   try{await request(path,'POST',{question_id:questionId,rounds:effectiveRounds,max_calls:effectiveCalls,dimensions,guidelines,reasoning_effort:effectiveEffort(effort,data?.reasoning_efforts)});setNotice('审阅任务已提交。');await refreshHistory();}
   finally{setSubmitting(false);}
  });
 }
 async function controlJob(id:string,action:'cancel'|'retry'){
  if(!canWrite)return;
  await mutate(async()=>{await request(`/jobs/${id}/${action}`,'POST',{});setNotice(action==='cancel'?'审阅任务已取消。':'审阅任务已重新提交。');await refreshHistory();});
 }
 async function refreshGrade(){
  try{await onApplied?.();setGradeRefreshPending(false);setGradeError('');}
  catch(e){setGradeRefreshPending(true);setGradeError('计分权重已保存，但未能刷新评分：'+(e as Error).message);}
 }
 async function apply(reportId:string){
  if(!canWrite||gradeRefreshPending)return;
  await mutate(async()=>{const result=await request(`${path}/${reportId}/apply`,'POST',{weight:weight/100});setNotice(`已按 ${weight}% 权重计入本题，当前本题得分为 ${result.score}。`);await refreshGrade();});
 }
 return <section className="quality-review"><button type="button" className="secondary" disabled={busy} onClick={()=>setOpen(!open)}>{open?'收起代码质量审阅':'代码质量审阅'}</button>{open&&<><p className="muted">AI 模型静态审阅代码。报告默认仅供教师参考；教师确认后，可以按指定权重与功能判题得分合并。</p><ErrorMessage message={error}/><ErrorMessage message={(history.error as Error|null)?.message||''}/><ErrorMessage message={gradeError}/><ErrorMessage message={streamError}/>{streamError&&activeId&&<button type="button" className="secondary" disabled={busy} onClick={()=>setStreamRevision(n=>n+1)}>重新连接审阅状态</button>}{history.isPending&&<p role="status" className="muted">正在读取审阅状态…</p>}{history.isError&&<button type="button" className="secondary" disabled={busy||history.isFetching} onClick={()=>void history.refetch()}>重新读取审阅状态</button>}{gradeRefreshPending&&<button type="button" className="secondary" disabled={busy} onClick={()=>void mutate(refreshGrade)}>重新读取评分</button>}{notice&&<p className="notice" role="status">{notice}</p>}<div className="form-grid"><label>审阅轮次<select value={effectiveRounds} disabled={!ready} onChange={e=>{const value=Number(e.target.value);setRounds(value);setMaxCalls(current=>Math.max(current,value));}}><option value={1}>1 轮</option><option value={3} disabled={maxCallsCap<3}>3 轮，取中位数</option><option value={5} disabled={maxCallsCap<5}>5 轮，取中位数</option></select></label><label>单任务模型调用额度<input type="number" min={effectiveRounds} max={maxCallsCap} value={effectiveCalls} disabled={!ready} onChange={e=>setMaxCalls(Math.max(effectiveRounds,Math.min(maxCallsCap,Math.floor(Number(e.target.value))||effectiveRounds)))}/><small className="muted">服务器上限 {maxCallsCap} 次</small></label>{dimensions.map((d,index)=><label key={index}>{d.name}满分<input type="number" min={1} max={100} disabled={busy} value={d.max} onChange={e=>setDimensions(dimensions.map((item,i)=>i===index?{...item,max:Number(e.target.value)}:item))}/></label>)}</div><p className={validDimensions?'muted':'error'} role="status">评分维度总分：{dimensionTotal} / 100{!validDimensions&&'，请调整各项满分。'}</p><label>补充审阅要求<textarea rows={3} maxLength={8000} disabled={busy} value={guidelines} onChange={e=>setGuidelines(e.target.value)}/></label><ReasoningEffortControl value={effort} options={data?.reasoning_efforts} onChange={setEffort} disabled={!ready||running}/><button disabled={!canWrite||!validDimensions||running} onClick={()=>void submitReview()}>提交后台审阅</button><ThinkingStatus active={submitting||jobs.some((j:any)=>j.status==='running')}/>{jobs.slice(0,5).map((job:any)=><div className="content-row" key={job.id}><span>{({queued:'等待审阅',running:'正在审阅',completed:'审阅完成',failed:'审阅失败',cancelled:'已取消'} as any)[job.status]}{job.error&&<small>{job.error}</small>}</span>{['queued','running'].includes(job.status)?<button className="text-button" disabled={!canWrite} onClick={()=>void controlJob(job.id,'cancel')}>取消</button>:['failed','cancelled'].includes(job.status)&&<button className="text-button" disabled={!canWrite} onClick={()=>void controlJob(job.id,'retry')}>重试</button>}</div>)}{reports.length>0&&<label>计入本题成绩权重（%）<input type="number" min={0} max={100} step={1} disabled={busy} value={weight} onChange={e=>setWeight(Math.min(100,Math.max(0,Number(e.target.value))))}/></label>}{reports.map((entry:any)=><details key={entry.id} className="review-report"><summary>{new Date(entry.created_at).toLocaleString()} · 质量参考评分 {entry.report.score} / 100</summary><p className="muted">模型：{entry.report.model||'未记录'} · 调用 {entry.report.model_calls??'—'} / {entry.report.call_limit??'—'} 次</p>{entry.report.rounds.map((round:any,index:number)=><div key={index}><h4>第 {index+1} 轮 · {round.score} 分</h4><ReasoningDisclosure reasoning={round.reasoning}/><p className="preserve-lines">{round.comment}</p><div className="muted">{entry.report.dimensions.map((d:any,i:number)=><span key={i}>{d.name}：{round.scores[i]} / {d.max}　</span>)}</div></div>)}<button type="button" className="secondary" disabled={!canWrite||gradeRefreshPending} onClick={()=>void apply(entry.id)}>按 {weight}% 权重计入本题</button></details>)}</>}</section>;
}

import {UserIdentity} from './UserAvatar';
import {useEffect,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {request} from '../lib/api';
import {terminalJob,waitForJobEvents} from '../lib/jobStatus';
import {csv} from '../lib/export';
import {Panel,ErrorMessage,Empty} from './ui';
function locationText(items:any[]=[]){return items.map(item=>item.start_line===item.end_line?`L${item.start_line}`:`L${item.start_line}–L${item.end_line}`).join('、')||'—';}
export default function SimilarityReview({assessmentId,students=[]}:{assessmentId:string;students?:{user_id:string;username?:string|null;avatar_asset_id?:string|null}[]}){
 const identities=new Map(students.map(student=>[student.user_id,student]));
 const [threshold,setThreshold]=useState(0.75),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [streamError,setStreamError]=useState(''),[streamRevision,setStreamRevision]=useState(0);
 const client=useQueryClient();
 type History={items:any[]};
 const history=useQuery({queryKey:['similarity-history',assessmentId],queryFn:({signal})=>request<History>(`/assessments/${assessmentId}/similarity?summary=true`,'GET',undefined,signal),refetchOnWindowFocus:true,gcTime:0});
 const jobs=history.data?.items??[];
 const activeId=jobs.slice(0,3).find(job=>typeof job.id==='string'&&['queued','running'].includes(job.status))?.id;
 useEffect(()=>{
  setStreamError('');
  if(history.isError||!activeId)return;
  const controller=new AbortController(),key=['similarity-history',assessmentId];
  void waitForJobEvents(`/jobs/${activeId}`,{signal:controller.signal,onValue:job=>{
   if(terminalJob(job.status))return;
   client.setQueryData<History>(key,current=>{
    if(!current||!current.items.some(item=>item.id===activeId&&['queued','running'].includes(item.status)&&item.status!==job.status))return current;
    return {...current,items:current.items.map(item=>item.id===activeId?{...item,status:job.status}:item)};
   });
  }}).then(()=>{
   if(!controller.signal.aborted)void client.invalidateQueries({queryKey:key,exact:true},{cancelRefetch:false});
  }).catch(e=>{if(!controller.signal.aborted)setStreamError((e as Error).message);});
  return()=>controller.abort();
 },[history.isError,activeId,assessmentId,client,streamRevision]);
 const completed=jobs.find(j=>j.status==='completed');
 const detail=useQuery({queryKey:['similarity-report',assessmentId,completed?.id,completed?.updated_at],queryFn:({signal})=>request(`/jobs/${completed.id}`,'GET',undefined,signal),enabled:!!completed&&!history.isError,staleTime:Infinity,gcTime:0,refetchOnWindowFocus:false});
 const report=history.isError?undefined:detail.data?.result;
 return <Panel title="编程题相似度"><ErrorMessage message={error||(history.error as Error|null)?.message||(detail.error as Error|null)?.message||streamError}/>{streamError&&activeId&&<button type="button" className="secondary" disabled={busy} onClick={()=>setStreamRevision(n=>n+1)}>重新连接检查状态</button>}<p className="muted">比较每位学生最近提交的 Java 代码，忽略注释、命名差异及题目提供的初始代码片段。结果供教师结合题目与代码审阅。</p><div className="inline-form"><label>相似度阈值<input type="number" min={0.3} max={1} step={0.05} value={threshold} onChange={e=>setThreshold(Number(e.target.value))}/></label><button disabled={busy||history.isPending||history.isError||jobs.some(j=>['queued','running'].includes(j.status))} onClick={async()=>{setBusy(true);setError('');try{await request(`/assessments/${assessmentId}/similarity`,'POST',{threshold});await history.refetch({cancelRefetch:false});}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}>后台检查相似度</button></div>{jobs.slice(0,3).map(j=><p className="muted" key={j.id}>{({queued:'等待检查',running:'正在检查',completed:'检查完成',failed:'检查失败',cancelled:'已取消'} as any)[j.status]} · {new Date(j.created_at).toLocaleString()} {j.error}</p>)}{report&&<><div className="section-actions"><span>分析 {report.submissions} 份有效代码，共 {report.total_pairs} 组达到阈值，展示前 {report.pairs.length} 组。</span><button className="secondary" onClick={()=>csv('编程题相似度',['题目','学生一','学号一','学生一相似位置','学生二','学号二','学生二相似位置','相似度'],report.pairs.map((p:any)=>[p.left.prompt,p.left.name,p.left.student_no,locationText(p.left_locations),p.right.name,p.right.student_no,locationText(p.right_locations),(p.similarity*100).toFixed(1)+'%']))}>导出 CSV</button></div><div className="table-scroll"><table><thead><tr><th>题目</th><th>学生一</th><th>学生二</th><th>相似位置</th><th>相似度</th></tr></thead><tbody>{report.pairs.map((pair:any,index:number)=><tr key={index}><td>{pair.left.prompt}</td><td><UserIdentity name={pair.left.name} username={identities.get(pair.left.user_id)?.username} assetId={identities.get(pair.left.user_id)?.avatar_asset_id} detail={pair.left.student_no}/></td><td><UserIdentity name={pair.right.name} username={identities.get(pair.right.user_id)?.username} assetId={identities.get(pair.right.user_id)?.avatar_asset_id} detail={pair.right.student_no}/></td><td><small>{locationText(pair.left_locations)} ↔ {locationText(pair.right_locations)}</small></td><td>{(pair.similarity*100).toFixed(1)}%</td></tr>)}</tbody></table></div>{!report.pairs.length&&<Empty>未发现达到当前阈值的代码组合。</Empty>}</>}</Panel>;
}

import AssessmentMarkdown from '../components/AssessmentMarkdown';
import {useEffect,useState} from 'react';
import {request} from '../lib/api';
import {Panel,ErrorMessage,PageHeading} from '../components/ui';
import Attempt from './Attempt';

export default function SecureExam({id}:{id:string}){
 return <SecureExamSession key={id} id={id}/>;
}

function SecureExamSession({id}:{id:string}){
 const [data,setData]=useState<any>(null),[attempt,setAttempt]=useState<string|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[revision,setRevision]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();
  setAttempt(null);setData(null);setError('');setLoading(true);
  void Promise.all([
   request(`/assessments/${id}`,'GET',undefined,controller.signal),
   request(`/assessments/${id}/attempts`,'GET',undefined,controller.signal)
  ]).then(([exam,history])=>{
   if(controller.signal.aborted)return;
   setData(exam);
   const previous=history.items.find((a:any)=>a.status==='working')||history.items[0];
   let justStarted:string|null=null;
   try{justStarted=sessionStorage.getItem('smartcourse-started-exam:'+id);sessionStorage.removeItem('smartcourse-started-exam:'+id);}catch{}
   if(previous&&(previous.status!=='working'||previous.id===justStarted))setAttempt(previous.id);
  }).catch(e=>{if(!controller.signal.aborted)setError(e.message);})
  .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[id,revision]);
 if(attempt)return <Attempt key={attempt} id={attempt} secure/>;
 return <><PageHeading eyebrow="SECURE EXAM" title={data?.title||'安全考试模式'} description="请参加指定考试。考试期间仅可使用本次考试的功能。"/><ErrorMessage message={error?'暂时无法进入考试，请重试或联系教师。':''}/>
  {loading?<Panel><p role="status">正在读取考试信息…</p></Panel>:!data?<Panel><button className="secondary" onClick={()=>setRevision(n=>n+1)}>重新加载考试</button></Panel>:<Panel title="考试说明">
   <AssessmentMarkdown text={data.config.instructions||'请仔细阅读题目，独立完成作答。'}/><p>作答时长：{data.config.duration_minutes||'—'} 分钟</p>
   <button disabled={busy} onClick={async()=>{if(busy)return;setBusy(true);setError('');try{const value=await request(`/assessments/${id}/start`,'POST',{});setAttempt(value.attempt_id);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}>{busy?'正在进入…':'进入考试'}</button>
  </Panel>}
 </>;
}

import {useEffect,useState} from 'react';
import {request} from '../lib/api';
import {Panel,ErrorMessage,PageHeading} from '../components/ui';
import Attempt from './Attempt';
export default function SecureExam({id}:{id:string}){
 const [data,setData]=useState<any>(null),[attempt,setAttempt]=useState<string|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{let active=true;setAttempt(null);setData(null);setError('');void Promise.all([request(`/assessments/${id}`),request(`/assessments/${id}/attempts`)]).then(([exam,history])=>{if(!active)return;setData(exam);const previous=history.items.find((a:any)=>a.status==='working')||history.items[0];let justStarted:string|null=null;try{justStarted=sessionStorage.getItem('smartcourse-started-exam:'+id);sessionStorage.removeItem('smartcourse-started-exam:'+id);}catch{}if(previous&&(previous.status!=='working'||previous.id===justStarted))setAttempt(previous.id);}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[id]);
 if(attempt)return <Attempt key={attempt} id={attempt} secure/>;
 return <><PageHeading eyebrow="SECURE EXAM" title={data?.title||'安全考试模式'} description="请参加指定考试。考试期间仅可使用本次考试的功能。"/><ErrorMessage message={error}/><Panel title="考试说明"><p className="preserve-lines">{data?.config.instructions||'请仔细阅读题目，独立完成作答。'}</p><p>作答时长：{data?.config.duration_minutes||'—'} 分钟</p><button disabled={!data||busy} onClick={async()=>{setBusy(true);setError('');try{const value=await request(`/assessments/${id}/start`,'POST',{});setAttempt(value.attempt_id);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}>{busy?'正在进入…':'进入考试'}</button></Panel></>;
}

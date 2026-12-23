import JavaWindow from './JavaWindow';
import {useEffect,useId,useRef,useState} from 'react';
import {useJudgeProgressOverlay} from './JudgeProgressOverlay';
import {ApiError,request} from '../lib/api';
import {ErrorMessage} from './ui';

import {connectJobEvents,judgeProgress,terminalJob as terminal,watchJobStatus} from '../lib/jobStatus';

export default function JudgeTaskStatus({id,attemptId,onChange}:{id:string;attemptId?:string;onChange:()=>void}){
 const [job,setJob]=useState<any>(null),[error,setError]=useState(''),[revision,setRevision]=useState(0),[busy,setBusy]=useState(false),[unavailable,setUnavailable]=useState(false);
 const toastSource=useId();
 // Reconnecting the event stream is not a new execution of this job.
 const [executionRevision,setExecutionRevision]=useState(0);
 const [activeJob,setActiveJob]=useState<string>();
 const knownProgress=job?judgeProgress(job.status,job.judge_phase,job.kind):null;
 const presentationId=id+':'+executionRevision;
 useJudgeProgressOverlay(toastSource,activeJob===presentationId?presentationId:undefined,'自动判题',
  unavailable?'unavailable':knownProgress?.phase??'checking',
  unavailable?'暂时无法读取任务状态':knownProgress?.phase==='finished'?'判题已结束，可查看评分结果':knownProgress?.label??'正在读取任务状态');
 const change=useRef(onChange);
 change.current=onChange;
 useEffect(()=>{
  setJob(null);setError('');setUnavailable(false);
  const endpoint=attemptId?`/attempts/${attemptId}/jobs/${id}` as const:`/jobs/${id}` as const;
  return watchJobStatus({
   read:signal=>request(endpoint,'GET',undefined,signal),
   connect:(onJob,onError)=>connectJobEvents(endpoint,onJob,onError),
   onValue:value=>{
    setJob(value);setError('');setUnavailable(false);
    if(terminal(value.status))change.current();
    else if(value.status==='queued'||value.status==='running')setActiveJob(presentationId);
   },
   onUnavailable:error=>{setError((error as Error).message);setUnavailable(true);},
   permanentError:error=>error instanceof ApiError&&[401,403,404,410,423,428].includes(error.status)
  });
 },[id,attemptId,revision]);
 async function control(action:'retry'|'cancel'){
  setBusy(true);setError('');
  try{await request(`/jobs/${id}/${action}`,'POST',{});if(action==='retry')setExecutionRevision(value=>value+1);setRevision(value=>value+1);}
  catch(e){setError((e as Error).message);}
  finally{setBusy(false);}
 }
 return <div className="judge-task"><ErrorMessage message={error}/><p role="status">自动判题：{unavailable?'暂时无法读取任务状态':job?judgeProgress(job.status,job.judge_phase,job.kind).label:'正在读取任务状态'}</p>
 {unavailable&&<button type="button" className="secondary" disabled={busy} onClick={()=>setRevision(value=>value+1)}>重新查询判题状态</button>}
 {!attemptId&&<JavaWindow png={job?.result?.window_png}/>}
 {job&&!attemptId&&job.error&&<p className="muted">{job.error}</p>}
 {job&&<div className="actions">{!attemptId&&['failed','cancelled'].includes(job.status)&&<button disabled={busy} className="secondary" onClick={()=>void control('retry')}>重试判题</button>}{!attemptId&&['queued','running'].includes(job.status)&&<button disabled={busy} className="secondary" onClick={()=>void control('cancel')}>取消判题任务</button>}<button className="text-button" onClick={onChange}>刷新评分结果</button></div>}</div>;
}

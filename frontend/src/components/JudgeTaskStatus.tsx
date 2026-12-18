import JavaWindow from './JavaWindow';
import {useEffect,useRef,useState} from 'react';
import {ApiError,request} from '../lib/api';
import {ErrorMessage} from './ui';

import {connectJobEvents,terminalJob as terminal,watchJobStatus} from '../lib/jobStatus';

export default function JudgeTaskStatus({id,attemptId,onChange}:{id:string;attemptId?:string;onChange:()=>void}){
 const [job,setJob]=useState<any>(null),[error,setError]=useState(''),[revision,setRevision]=useState(0),[busy,setBusy]=useState(false),[unavailable,setUnavailable]=useState(false);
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
   },
   onUnavailable:error=>{setError((error as Error).message);setUnavailable(true);},
   permanentError:error=>error instanceof ApiError&&[401,403,404,410,423,428].includes(error.status),
   pollMs:4000
  });
 },[id,attemptId,revision]);
 async function control(action:'retry'|'cancel'){
  setBusy(true);setError('');
  try{await request(`/jobs/${id}/${action}`,'POST',{});setRevision(value=>value+1);}
  catch(e){setError((e as Error).message);}
  finally{setBusy(false);}
 }
 return <div className="judge-task"><ErrorMessage message={error}/><p role="status">自动判题：{unavailable?'暂时无法读取任务状态':job?({queued:'排队中',running:'执行中',completed:'已完成',failed:'执行失败',cancelled:'已取消'} as Record<string,string>)[job.status]||job.status:'正在读取任务状态'}</p>
 {unavailable&&<button type="button" className="secondary" disabled={busy} onClick={()=>setRevision(value=>value+1)}>重新查询判题状态</button>}
 {job&&!unavailable&&!terminal(job.status)&&<progress aria-label="自动判题进度" max={1} value={Number(job.progress)||0}/>}
 {!attemptId&&<JavaWindow png={job?.result?.window_png}/>}
 {job&&!attemptId&&job.error&&<p className="muted">{job.error}</p>}
 {job&&<div className="actions">{!attemptId&&['failed','cancelled'].includes(job.status)&&<button disabled={busy} className="secondary" onClick={()=>void control('retry')}>重试判题</button>}{!attemptId&&['queued','running'].includes(job.status)&&<button disabled={busy} className="secondary" onClick={()=>void control('cancel')}>取消判题任务</button>}<button className="text-button" onClick={onChange}>刷新评分结果</button></div>}</div>;
}

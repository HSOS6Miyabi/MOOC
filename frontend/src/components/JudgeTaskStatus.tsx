import {useEffect,useRef,useState} from 'react';
import {ApiError,request} from '../lib/api';
import {ErrorMessage} from './ui';

const terminal=(status:string)=>['completed','failed','cancelled'].includes(status);

export default function JudgeTaskStatus({id,attemptId,onChange}:{id:string;attemptId?:string;onChange:()=>void}){
 const [job,setJob]=useState<any>(null),[error,setError]=useState(''),[revision,setRevision]=useState(0),[busy,setBusy]=useState(false),[unavailable,setUnavailable]=useState(false);
 const change=useRef(onChange);
 change.current=onChange;
 useEffect(()=>{
  const controller=new AbortController();
  let disposed=false,finished=false,timer:ReturnType<typeof setTimeout>|undefined,source:EventSource|undefined,failures=0;
  setJob(null);setError('');setUnavailable(false);
  const endpoint=attemptId?`/attempts/${attemptId}/jobs/${id}` as const:`/jobs/${id}` as const;
  const stop=()=>{source?.close();if(timer){clearTimeout(timer);timer=undefined;}};
  const apply=(value:any)=>{
   if(disposed||finished)return;
   failures=0;setJob(value);setError('');setUnavailable(false);
   if(terminal(value.status)){finished=true;stop();change.current();}
  };
  const poll=async()=>{
   if(disposed||finished)return;
   try{apply(await request(endpoint,'GET',undefined,controller.signal));}
   catch(e){
    if(disposed||finished)return;
    failures++;
    if(failures>=3||e instanceof ApiError&&[401,403,404,410,423,428].includes(e.status)){
     setError((e as Error).message);setUnavailable(true);stop();return;
    }
   }
   if(!disposed&&!finished)timer=setTimeout(poll,4000);
  };
  source=new EventSource('/api/v1'+endpoint+'/events');
  source.addEventListener('job',event=>{try{apply(JSON.parse((event as MessageEvent).data));}catch{}});
  source.onerror=()=>{
   if(disposed||finished)return;
   source?.close();
   if(!timer)timer=setTimeout(poll,0);
  };
  return()=>{disposed=true;controller.abort();stop();};
 },[id,attemptId,revision]);
 async function control(action:'retry'|'cancel'){
  setBusy(true);setError('');
  try{await request(`/jobs/${id}/${action}`,'POST',{});setRevision(value=>value+1);}
  catch(e){setError((e as Error).message);}
  finally{setBusy(false);}
 }
 return <div className="judge-task"><ErrorMessage message={error}/><p role="status">自动判题：{job?({queued:'排队中',running:'执行中',completed:'已完成',failed:'执行失败',cancelled:'已取消'} as Record<string,string>)[job.status]||job.status:unavailable?'暂时无法读取任务状态':'正在读取任务状态'}</p>
 {unavailable&&<button type="button" className="secondary" disabled={busy} onClick={()=>setRevision(value=>value+1)}>重新查询判题状态</button>}
 {job&&!terminal(job.status)&&<progress aria-label="自动判题进度" max={1} value={Number(job.progress)||0}/>}
 {job&&!attemptId&&job.error&&<p className="muted">{job.error}</p>}
 {job&&<div className="actions">{!attemptId&&['failed','cancelled'].includes(job.status)&&<button disabled={busy} className="secondary" onClick={()=>void control('retry')}>重试判题</button>}{!attemptId&&['queued','running'].includes(job.status)&&<button disabled={busy} className="secondary" onClick={()=>void control('cancel')}>取消判题任务</button>}<button className="text-button" onClick={onChange}>刷新评分结果</button></div>}</div>;
}

import {useEffect,useRef,useState} from 'react';
import {ApiError,request} from '../lib/api';
import {withRequestTimeout} from '../lib/requestTimeout';

type StartReply={attempt_id:string;browser_restricted?:boolean};
type Recovery='unchecked'|'working'|'not-working';

export default function AssessmentStartButton({id,label,onStarted,onError}:{
 id:string;label:string;onStarted:(value:StartReply)=>void;onError:(message:string)=>void;
}){
 const active=useRef<AbortController|null>(null);
 const [busy,setBusy]=useState(false),[recovery,setRecovery]=useState<Recovery|null>(null);
 useEffect(()=>()=>{active.current?.abort();active.current=null;},[id]);

 async function click(){
  if(active.current)return;
  const controller=new AbortController();
  active.current=controller;
  setBusy(true);onError('');
  const options={signal:controller.signal};
  async function check(){
   try{
    const result=await withRequestTimeout(signal=>request(`/assessments/${id}/attempts`,'GET',undefined,signal),options);
    if(!Array.isArray(result.items))throw new Error('作答状态响应无效。');
    if(!controller.signal.aborted)setRecovery(result.items.some((row:{status?:string})=>row?.status==='working')?'working':'not-working');
   }catch{
    if(!controller.signal.aborted){setRecovery('unchecked');onError('暂时无法确认作答状态，请先重新检查。');}
   }
  }
  try{
   if(recovery==='unchecked'){await check();return;}
   let value:StartReply;
   try{
    const response=await withRequestTimeout(signal=>request(`/assessments/${id}/start`,'POST',{},signal),options);
    if(typeof response?.attempt_id!=='string'||!response.attempt_id||(response.browser_restricted!==undefined&&typeof response.browser_restricted!=='boolean'))
     throw new Error('进入作答响应无效。');
    value={attempt_id:response.attempt_id,browser_restricted:response.browser_restricted};
   }catch(error){
    if(controller.signal.aborted)return;
    if(error instanceof ApiError&&error.status>=400&&error.status<500&&error.status!==408){
     setRecovery(null);onError(error.message);return;
    }
    setRecovery('unchecked');
    await check();
    return;
   }
   if(!controller.signal.aborted){setRecovery(null);onStarted(value);}
  }finally{
   if(active.current===controller){active.current=null;setBusy(false);}
  }
 }
 return <>
  <button disabled={busy} onClick={()=>void click()}>
   {busy?(recovery==='unchecked'?'正在检查作答状态…':'正在进入…'):recovery==='unchecked'?'检查作答状态':recovery==='working'?'继续已开始的作答':recovery==='not-working'?'再次尝试进入':label}
  </button>
  {!busy&&(recovery==='working'||recovery==='not-working')&&<small role="status">
   {recovery==='working'?'服务器已有未结束的作答，继续时会重新验证本浏览器。':'暂未确认开始作答。你可以再次进入。'}
  </small>}
 </>;
}

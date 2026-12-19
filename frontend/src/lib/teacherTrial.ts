import {ApiError,request} from './api.ts';
import {withRequestTimeout} from './requestTimeout.ts';
import {randomUuid} from './uuid.ts';
import {judgeProgress,waitForJobEvents,type JudgeProgress} from './jobStatus.ts';

type OnPhase=(stage:JudgeProgress)=>void;
type TrialJob={status:string;result?:any;error?:string;updated_at?:string};
const checking:JudgeProgress={phase:'checking',label:'已收到试运行编号，正在查询状态',terminal:false};

// If POST failed ambiguously reuse the idempotency token. Once a ticket was
// obtained, retries subscribe to that job directly instead of submitting again.
const outstanding=new Map<string,{token:string;ticket?:string}>();
const storageKey=(id:string,q:string)=>'sc-trial-ticket:'+id+':'+q;
export function storedTrial(id:string,q:string){
 try{const s=JSON.parse(sessionStorage.getItem(storageKey(id,q))||'null');return typeof s?.job==='string'&&Date.now()-s.at<86400000?s.job as string:null;}catch{return null;}
}
export async function teacherTrial(id:string,body:Record<string,unknown>,progress:(s:string)=>void,onPhase?:OnPhase){
 const key=JSON.stringify([id,body]),state=outstanding.get(key)??{token:randomUuid(),ticket:undefined};
 outstanding.set(key,state);
 if(outstanding.size>48)outstanding.delete(outstanding.keys().next().value!);
 if(!state.ticket){
  let queued;
  try{queued=await withRequestTimeout(signal=>request(`/assessments/${id}/trial`,'POST',{...body,async_id:state.token},signal),{timeoutMs:12000,message:'提交状态尚未确认，保留代码。再次查询会使用同一任务编号。'});}
  catch(e){if(e instanceof ApiError&&[400,401,403,404,409,422,429,503].includes(e.status))outstanding.delete(key);throw e;}
  if(!queued.job_id){outstanding.delete(key);onPhase?.(judgeProgress('completed'));return queued;}
  state.ticket=queued.job_id;
  try{sessionStorage.setItem(storageKey(id,String(body.run_question||'*')),JSON.stringify({job:state.ticket,at:Date.now()}));}catch{}
 }
 // An idempotent submission returns a ticket, not an authoritative queue state.
 onPhase?.(checking);progress(checking.label);
 try{const result=await readTrial(state.ticket!,progress,undefined,onPhase);outstanding.delete(key);return result;}
 catch(e){if(e instanceof TerminalTrialError)outstanding.delete(key);throw e;}
}
class TerminalTrialError extends Error{}
export async function readTrial(ticket:string,progress:(s:string)=>void,onComplete?:(updatedAt?:string)=>void,onPhase?:OnPhase){
 let job:TrialJob;
 try{
  job=await waitForJobEvents<TrialJob>(`/jobs/${encodeURIComponent(ticket)}`,{
   read:request<TrialJob>,timeoutMs:320000,
   onValue(value){
    const stage=judgeProgress(value.status);
    onPhase?.(stage);
    if(!stage.terminal)progress(stage.label);
   },
  });
 }catch(error){
  if(error instanceof Error&&error.name==='TimeoutError'){
   throw new DOMException('尚未收到试运行结果，代码已保留。再次查询将使用原任务编号。','TimeoutError');
  }
  throw error;
 }
 const stage=judgeProgress(job.status);
 if(stage.phase!=='finished')throw new TerminalTrialError(job.error||stage.label);
 onComplete?.(typeof job.updated_at==='string'?job.updated_at:undefined);
 return job.result;
}

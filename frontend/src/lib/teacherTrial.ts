import {ApiError,request} from './api.ts';
import {withRequestTimeout} from './requestTimeout.ts';
import {randomUuid} from './uuid.ts';
import {judgeProgress,type JudgeProgress} from './jobStatus.ts';

type OnPhase=(stage:JudgeProgress)=>void;
const checking:JudgeProgress={phase:'checking',label:'已收到试运行编号，正在查询状态',terminal:false};

// Reuse the ticket after an ambiguous network failure. Only GETs are polled.
const outstanding=new Map<string,string>();
const storageKey=(id:string,q:string)=>'sc-trial-ticket:'+id+':'+q;
export function storedTrial(id:string,q:string){
 try{const s=JSON.parse(sessionStorage.getItem(storageKey(id,q))||'null');return typeof s?.job==='string'&&Date.now()-s.at<86400000?s.job as string:null;}catch{return null;}
}
export async function teacherTrial(id:string,body:Record<string,unknown>,progress:(s:string)=>void,onPhase?:OnPhase){
 const key=JSON.stringify([id,body]),token=outstanding.get(key)??randomUuid();outstanding.set(key,token);
 if(outstanding.size>48)outstanding.delete(outstanding.keys().next().value!);
 let queued;
 try{queued=await withRequestTimeout(signal=>request(`/assessments/${id}/trial`,'POST',{...body,async_id:token},signal),{timeoutMs:12000,message:'提交状态尚未确认，保留代码。再次查询会使用同一任务编号。'});}
 catch(e){if(e instanceof ApiError&&[400,401,403,404,409,422,429,503].includes(e.status))outstanding.delete(key);throw e;}
 if(!queued.job_id){outstanding.delete(key);onPhase?.(judgeProgress('completed'));return queued;}
 try{sessionStorage.setItem(storageKey(id,String(body.run_question||'*')),JSON.stringify({job:queued.job_id,at:Date.now()}));}catch{}
 // An idempotent submission returns a ticket, not an authoritative queue state.
 onPhase?.(checking);progress(checking.label);try{const result=await readTrial(queued.job_id,progress,undefined,onPhase);outstanding.delete(key);return result;}
 catch(e){if(e instanceof TerminalTrialError)outstanding.delete(key);throw e;}
}
class TerminalTrialError extends Error{}
export async function readTrial(ticket:string,progress:(s:string)=>void,onComplete?:(updatedAt?:string)=>void,onPhase?:OnPhase){
 const until=Date.now()+320000;
 while(Date.now()<until){
  const job=await withRequestTimeout(signal=>request(`/jobs/${ticket}`,'GET',undefined,signal),{timeoutMs:9000,message:'无法读取试运行状态；代码仍在，重试会查询原任务。'});
  const stage=judgeProgress(job?.status);
  onPhase?.(stage);
  if(stage.phase==='finished'){
   onComplete?.(typeof job.updated_at==='string'?job.updated_at:undefined);
   return job.result;
  }
  if(stage.terminal)throw new TerminalTrialError(job.error||stage.label);
  progress(stage.label);
  await new Promise(resolve=>setTimeout(resolve,800));
 }
 throw new Error('尚未收到试运行结果，代码已保留。再次查询将使用原任务编号。');
}

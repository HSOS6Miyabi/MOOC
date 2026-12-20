import {ApiError,request,type ApiRequestPath} from './api.ts';

export type JudgeProgress=Readonly<{
 phase:'checking'|'queued'|'worker_claimed'|'preparing'|'provider_requested'|'scoring'|'finished'|'failed'|'cancelled'|'unavailable';
 label:string;
 terminal:boolean;
}>;

// These are the database job states, not guest process stages. A worker's
// lease can cover runtime checks, waiting for a guest, compilation or execution.
const knownJobProgress={
 queued:{phase:'queued',label:'排队中，等待判题节点',terminal:false},
 running:{phase:'worker_claimed',label:'判题节点已接单，等待结果',terminal:false},
 completed:{phase:'finished',label:'已收到运行结果',terminal:true},
 failed:{phase:'failed',label:'运行任务未完成',terminal:true},
 cancelled:{phase:'cancelled',label:'运行任务已取消',terminal:true},
} as const satisfies Record<string,JudgeProgress>;
type KnownJobStatus=keyof typeof knownJobProgress;
const isKnownJobStatus=(status:unknown):status is KnownJobStatus=>typeof status==='string'&&Object.hasOwn(knownJobProgress,status);
const unavailableProgress:JudgeProgress={phase:'unavailable',label:'任务状态暂不可用',terminal:false};

const runningJudgePhases={
 preparing:{phase:'preparing',label:'判题任务已接单，正在准备',terminal:false},
 provider_requested:{phase:'provider_requested',label:'等待判题节点返回结果',terminal:false},
 scoring:{phase:'scoring',label:'正在处理测试结果',terminal:false},
} as const satisfies Record<string,JudgeProgress>;

export function judgeProgress(status:unknown,phase?:unknown,kind?:unknown):JudgeProgress{
 if(status==='running'&&(kind==='java_run'||kind==='judge')
    &&typeof phase==='string'&&Object.hasOwn(runningJudgePhases,phase)
    &&(phase!=='scoring'||kind==='judge'))
  return runningJudgePhases[phase as keyof typeof runningJudgePhases];
 return isKnownJobStatus(status)?knownJobProgress[status]:unavailableProgress;
}

export function terminalJob(status:string):boolean{
 return judgeProgress(status).terminal;
}

type Job={status:KnownJobStatus;[key:string]:any};
type Connect=(onJob:(data:string)=>void,onError:(error?:unknown)=>void)=>()=>void;
type WatchOptions={
 read?:(signal:AbortSignal)=>Promise<unknown>;
 connect:Connect;
 onValue:(job:Job)=>void;
 onUnavailable:(error:unknown)=>void;
 permanentError?:(error:unknown)=>boolean;
 streamTimeoutMs?:number;
 readTimeoutMs?:number;
 timeoutMs?:number;
};
type WaitOptions<T>={
 signal?:AbortSignal;
 onValue?:(job:T)=>void;
 read?:(endpoint:ApiRequestPath,method:'GET',body:undefined,signal:AbortSignal)=>Promise<T>;
 timeoutMs?:number;
};
const reconnectDelays=[250,750,1500,3000,6000] as const;
const maxWatchMs=7_200_000;
const accessErrorCodes=new Set([401,403,404,410,423,428]);
const examStreamStopped='安全考试期间任务状态推送已停止';
const isAccessError=(error:unknown)=>!!error&&typeof error==='object'&&'status' in error&&typeof error.status==='number'&&accessErrorCodes.has(error.status);
const deadlineError=(message:string)=>new DOMException(message,'TimeoutError');
const abortError=()=>new DOMException('已停止等待任务状态。','AbortError');
function jobValue(value:unknown):Job{
 if(!value||typeof value!=='object'||Array.isArray(value)||!('status' in value)||!isKnownJobStatus(value.status))throw new Error('任务状态响应格式无效。');
 return value as Job;
}
function sameSnapshotKey(value:Job){
 // Older servers include moving elapsed-time counters even when the job has not
 // changed. Ignore those top-level fields, but retain progress, output and errors.
 return JSON.stringify(Object.keys(value).sort().filter(k=>k!=='queue_ms'&&k!=='execution_ms').map(k=>[k,value[k]]));
}

export function connectJobEvents(endpoint:string,onJob:(data:string)=>void,onError:(error?:unknown)=>void):()=>void{
 const suffix=endpoint.search(/[?#]/);
 const path=suffix<0?endpoint:endpoint.slice(0,suffix);
 const source=new EventSource('/api/v1'+path+'/events'+(suffix<0?'':endpoint.slice(suffix)));
 const job=(event:Event)=>onJob((event as MessageEvent<string>).data);
 const broken=(event:Event)=>{
  // A named server "error" event can disclose an explicit access stop. Native
  // network errors do not expose the HTTP status; a single recovery GET can.
  if(event instanceof MessageEvent&&typeof event.data==='string'){
   try{
    const value=JSON.parse(event.data);
    const status=value?.error===examStreamStopped?423:value?.status;
    if(typeof status==='number'&&accessErrorCodes.has(status)){
     onError(new ApiError(typeof value.error==='string'?value.error:'任务状态不可用。',status));
     return;
    }
   }catch{/* a malformed event is just a broken stream */}
  }
  onError();
 };
 source.addEventListener('job',job);
 source.addEventListener('error',broken);
 return ()=>{
  source.removeEventListener('job',job);
  source.removeEventListener('error',broken);
  source.close();
 };
}

type Timer=ReturnType<typeof setTimeout>;
type Link={first?:Timer;close?:()=>void};
function observe({read,connect,onValue,onUnavailable,permanentError,streamTimeoutMs=15000,readTimeoutMs=9000,timeoutMs=maxWatchMs,signal}:WatchOptions&{signal?:AbortSignal}):()=>void{
 let stopped=false,reconnects=0,triedRescue=false;
 let link:Link|undefined,lastSnapshot:string|undefined;
 let retry:Timer|undefined,overall:Timer|undefined,reading:Timer|undefined;
 let requestAbort:AbortController|undefined;
 const permanent=(error:unknown)=>isAccessError(error)||!!permanentError?.(error);
 function closeLink(active:Link|undefined=link){
  if(!active)return;
  if(link===active)link=undefined;
  clearTimeout(active.first);
  active.close?.();
 }
 function stop(){
  if(stopped)return;
  stopped=true;
  clearTimeout(retry);clearTimeout(overall);clearTimeout(reading);
  signal?.removeEventListener('abort',cancel);
  closeLink();
  requestAbort?.abort();
  requestAbort=undefined;
 }
 function fail(error:unknown){
  if(stopped)return;
  stop();onUnavailable(error);
 }
 function cancel(){fail(abortError());}
 function apply(value:Job){
  if(stopped)return;
  const key=sameSnapshotKey(value);
  if(terminalJob(value.status))stop();
  if(key===lastSnapshot)return;
  lastSnapshot=key;
  try{onValue(value);}catch(error){stop();onUnavailable(error);}
 }
 function unavailable(){return deadlineError('任务状态连接已中断，请重新打开任务查看。');}
 async function rescue(){
  if(stopped||triedRescue)return;
  triedRescue=true;
  if(!read){fail(unavailable());return;}
  const controller=new AbortController();
  requestAbort=controller;
  reading=setTimeout(()=>fail(deadlineError('读取任务最终状态超时，请重试。')),readTimeoutMs);
  try{
   const value=jobValue(await read(controller.signal));
   if(stopped)return;
   if(terminalJob(value.status))apply(value);
   else fail(unavailable());
  }catch(error){
   if(!stopped)fail(permanent(error)?error:unavailable());
  }finally{
   clearTimeout(reading);
   if(requestAbort===controller)requestAbort=undefined;
  }
 }
 function disconnected(active:Link,error?:unknown){
  if(stopped||link!==active)return;
  closeLink(active);
  if(error!==undefined&&permanent(error)){fail(error);return;}
  if(reconnects>=reconnectDelays.length){void rescue();return;}
  retry=setTimeout(open,reconnectDelays[reconnects++]);
 }
 function open(){
  if(stopped)return;
  const active:Link={};
  link=active;
  active.first=setTimeout(()=>disconnected(active),streamTimeoutMs);
  try{
   const close=connect(raw=>{
    if(stopped||link!==active)return;
    let value:Job;
    try{value=jobValue(JSON.parse(raw));}catch{return;}
    // The initial snapshot is a connection handshake, not an idle timer.
    // Standard SSE comments may be the only future traffic until the job changes.
    clearTimeout(active.first);active.first=undefined;
    apply(value);
   },error=>disconnected(active,error));
   if(stopped||link!==active)close();
   else active.close=close;
  }catch(error){disconnected(active,error);}
 }
 if(signal?.aborted)cancel();
 else{
  signal?.addEventListener('abort',cancel,{once:true});
  const limit=Number.isFinite(timeoutMs)?Math.max(1,Math.min(timeoutMs,maxWatchMs)):maxWatchMs;
  overall=setTimeout(()=>fail(deadlineError('等待任务状态超时，请重新打开任务查看。')),limit);
  open();
 }
 return stop;
}

export function watchJobStatus(options:WatchOptions):()=>void{
 return observe(options);
}

/** Subscribe until a terminal job; use at most one terminal-state GET after failed reconnects. */
export function waitForJobEvents<T extends {status:string}>(endpoint:ApiRequestPath,{signal,onValue,read=request<T>,timeoutMs}:WaitOptions<T>={}):Promise<T>{
 return new Promise<T>((resolve,reject)=>{
  observe({
   signal,timeoutMs,
   read:current=>read(endpoint,'GET',undefined,current),
   connect:(job,error)=>connectJobEvents(endpoint,job,error),
   onValue:value=>{
    const typed=value as T;
    onValue?.(typed);
    if(terminalJob(value.status))resolve(typed);
   },
   onUnavailable:reject,
  });
 });
}

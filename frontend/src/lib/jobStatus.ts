export type JudgeProgress=Readonly<{
 phase:'checking'|'queued'|'worker_claimed'|'finished'|'failed'|'cancelled'|'unavailable';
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

export function judgeProgress(status:unknown):JudgeProgress{
 return isKnownJobStatus(status)?knownJobProgress[status]:unavailableProgress;
}

export function terminalJob(status:string):boolean{
 return judgeProgress(status).terminal;
}

type Job={status:KnownJobStatus;[key:string]:any};
type WatchOptions={
 read:(signal:AbortSignal)=>Promise<unknown>;
 connect:(onJob:(data:string)=>void,onError:()=>void)=>()=>void;
 onValue:(job:Job)=>void;
 onUnavailable:(error:unknown)=>void;
 permanentError:(error:unknown)=>boolean;
 pollMs:number;
 streamTimeoutMs?:number;
 readTimeoutMs?:number;
};
function jobValue(value:unknown):Job{
 if(!value||typeof value!=='object'||!('status' in value)||!isKnownJobStatus(value.status))throw new Error('任务状态响应格式无效。');
 return value as Job;
}

export function connectJobEvents(endpoint:string,onJob:(data:string)=>void,onError:()=>void):()=>void{
 const source=new EventSource('/api/v1'+endpoint+'/events');
 source.addEventListener('job',event=>onJob((event as MessageEvent).data));
 source.onerror=onError;
 return ()=>source.close();
}

export function watchJobStatus({read,connect,onValue,onUnavailable,permanentError,pollMs,streamTimeoutMs=15000,readTimeoutMs=15000}:WatchOptions):()=>void{
 let stopped=false,polling=false,failures=0;
 let closeStream:(()=>void)|undefined;
 let timer:ReturnType<typeof setTimeout>|undefined;
 let currentRead:AbortController|undefined;
 const clear=()=>{clearTimeout(timer);timer=undefined;};
 function stop(){
  if(stopped)return;
  stopped=true;clear();closeStream?.();closeStream=undefined;
  currentRead?.abort();currentRead=undefined;
 }
 function apply(value:Job){
  if(stopped)return;
  failures=0;
  if(terminalJob(value.status))stop();
  onValue(value);
 }
 async function poll(){
  if(stopped)return;
  const controller=new AbortController();currentRead=controller;
  let timeout:ReturnType<typeof setTimeout>|undefined;
  try{
   const deadline=new Promise<never>((_,reject)=>{
    timeout=setTimeout(()=>{reject(new Error('读取任务状态超时，请重试。'));controller.abort();},readTimeoutMs);
   });
   const value=await Promise.race([Promise.resolve().then(()=>{controller.signal.throwIfAborted();return read(controller.signal);}),deadline]);
   if(!stopped)apply(jobValue(value));
  }catch(error){
   if(stopped)return;
   if(++failures>=3||permanentError(error)){
    stop();onUnavailable(error);return;
   }
  }finally{
   clearTimeout(timeout);
   if(currentRead===controller)currentRead=undefined;
  }
  if(!stopped)timer=setTimeout(()=>void poll(),pollMs);
 }
 function fallback(){
  if(stopped||polling)return;
  polling=true;clear();closeStream?.();closeStream=undefined;
  timer=setTimeout(()=>void poll(),0);
 }
 function armStreamTimeout(){clear();timer=setTimeout(fallback,streamTimeoutMs);}
 armStreamTimeout();
 try{
  const close=connect(raw=>{
   if(stopped||polling)return;
   let value:Job;
   try{value=jobValue(JSON.parse(raw));}catch{return;}
   apply(value);
   if(!stopped&&!polling)armStreamTimeout();
  },fallback);
  if(stopped||polling)close();else closeStream=close;
 }catch{fallback();}
 return stop;
}

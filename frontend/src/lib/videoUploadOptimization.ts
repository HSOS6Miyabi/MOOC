import {request,type Asset,type UploadPhase} from './api.ts';
import {preferredServerEncoder,serverEncoderOptions} from './videoEncodingPreferences.ts';

function wait(signal:AbortSignal):Promise<void>{
 signal.throwIfAborted();
 return new Promise((resolve,reject)=>{
  const finish=()=>{signal.removeEventListener('abort',cancel);resolve();};
  const timer=setTimeout(finish,1000);
  function cancel(){clearTimeout(timer);signal.removeEventListener('abort',cancel);reject(new DOMException('操作已取消','AbortError'));}
  signal.addEventListener('abort',cancel,{once:true});
 });
}

export function chooseOptimizedAsset(source:Asset,output:Asset,maximum:number):Asset{
 return output.state==='ready'&&output.size>0&&output.size<source.size&&output.size<=maximum?output:source;
}

export async function optimizeUploadedVideo(source:Asset,maximum:number,onProgress?:(percent:number)=>void,signal?:AbortSignal,onPhase?:(phase:UploadPhase)=>void):Promise<Asset>{
 const active=signal??new AbortController().signal;
 active.throwIfAborted();
 if(!Number.isFinite(maximum)||maximum<1)throw new Error('附件大小限制无效。');
 const deadline=Date.now()+7200000;
 let job:string|undefined;
 try{
  onPhase?.('compressing');onProgress?.(0);
  while(source.state==='processing'){
   if(Date.now()>deadline)throw new Error('读取原视频信息超时。');
   await wait(active);
   source={...source,...await request<Asset>(`/assets/${source.id}/metadata`,'GET',undefined,active)};
  }
  if(source.state!=='ready')throw new Error('原视频处理失败。');
  const capabilities=await request('/media/encoders','GET',undefined,active);
  const encoder=preferredServerEncoder(serverEncoderOptions(capabilities.workers||[]));
  if(!encoder){
   console.warn('[video encoding]',{codec:source.metadata?.codec,encoder:null,message:'服务器没有可用的视频编码器，保留原视频。'});
   return source;
  }
  const options=encoder==='libvpx-vp9'?{encoder,crf:24,cpu_used:2}:encoder==='libx264'||encoder==='libx265'?{encoder,crf:24,preset:'medium'}:{encoder,cq:20,preset:'p6'};
  const task=await request<{job_id:string;asset_id:string}>(`/assets/${source.id}/encode`,'POST',options,active);
  job=task.job_id;
  for(;;){
   if(Date.now()>deadline)throw new Error('服务器视频编码超时。');
   await wait(active);
   const result=await request(`/jobs/${job}`,'GET',undefined,active);
   onProgress?.(Math.max(0,Math.min(99,Number(result.progress||0)*100)));
   if(['failed','cancelled'].includes(result.status))throw new Error(result.error||'服务器视频编码未完成。');
   if(result.status==='completed')break;
  }
  job=undefined;
  const output={...await request<Asset>(`/assets/${task.asset_id}/metadata`,'GET',undefined,active),id:task.asset_id,url:`/api/v1/assets/${task.asset_id}`};
  active.throwIfAborted();
  onProgress?.(100);
  return chooseOptimizedAsset(source,output,maximum);
 }finally{
  if(job)void request(`/jobs/${job}/cancel`,'POST',{}).catch(()=>{});
 }
}

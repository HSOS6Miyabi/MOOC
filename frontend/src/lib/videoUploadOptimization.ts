import {request,type Asset,type UploadPhase} from './api.ts';
import {waitForJobEvents} from './jobStatus.ts';
import {waitForAssetReady} from './draftAsset.ts';

export type VideoJob={status:string;progress?:number;log?:string;error?:string;result?:{size?:number}};
export const VIDEO_JOB_TIMEOUT_MS=7200000;
export function videoJobPercent(job:VideoJob,maximum:number){
 const value=Number(job.progress??0);
 return Number.isFinite(value)?Math.max(0,Math.min(maximum,value*100)):0;
}
import {preferredServerEncoder,serverEncoderOptions,chooseOptimizedAsset} from './videoEncodingPreferences.ts';

export async function optimizeUploadedVideo(source:Asset,maximum:number,onProgress?:(percent:number)=>void,signal?:AbortSignal,onPhase?:(phase:UploadPhase)=>void):Promise<Asset>{
 const active=signal??new AbortController().signal;
 active.throwIfAborted();
 if(!Number.isFinite(maximum)||maximum<1)throw new Error('附件大小限制无效。');
 const deadline=Date.now()+VIDEO_JOB_TIMEOUT_MS;
 let job:string|undefined;
 try{
  onPhase?.('compressing');onProgress?.(0);
  const sourceBudget=deadline-Date.now();
  if(sourceBudget<=0)throw new Error('读取原视频信息超时。');
  source=await waitForAssetReady(source,active,{timeoutMs:sourceBudget});
  if(source.state!=='ready')throw new Error('原视频处理失败。');
  const capabilities=await request('/media/encoders','GET',undefined,active);
  const encoder=preferredServerEncoder(serverEncoderOptions(capabilities.workers||[]));
  if(!encoder){
   console.warn('[video encoding]',{codec:source.metadata?.codec,encoder:null,message:'服务器没有可用的视频编码器，保留原视频。'});
   return source;
  }
  const options=encoder==='libvpx-vp9'?{encoder,crf:24,cpu_used:2}:encoder==='libx264'||encoder==='libx265'?{encoder,crf:24,preset:'medium'}:{encoder,cq:20,preset:'p6'};
  console.info('[video encoding]',{method:'server',codec:source.metadata?.codec,encoder});
  const task=await request<{job_id:string;asset_id:string}>(`/assets/${source.id}/encode`,'POST',options,active);
  job=task.job_id;
  const remaining=deadline-Date.now();
  if(remaining<=0)throw new Error('服务器视频编码超时。');
  let result:VideoJob;
  try{
   result=await waitForJobEvents<VideoJob>(`/jobs/${encodeURIComponent(job!)}`,{
    signal:active,read:request<VideoJob>,timeoutMs:remaining,
    onValue:value=>onProgress?.(videoJobPercent(value,99)),
   });
  }catch(error){
   if(error instanceof Error&&error.name==='TimeoutError')throw new DOMException('服务器视频编码超时。','TimeoutError');
   throw error;
  }
  job=undefined;
  if(result.status!=='completed')throw new Error(result.error||'服务器视频编码未完成。');
  const output={...await request<Asset>(`/assets/${task.asset_id}/metadata`,'GET',undefined,active),id:task.asset_id,url:`/api/v1/assets/${task.asset_id}`};
  active.throwIfAborted();
  onProgress?.(100);
  return chooseOptimizedAsset(source,output,maximum);
 }finally{
  if(job)await request(`/jobs/${job}/cancel`,'POST',{}).catch(()=>{});
 }
}

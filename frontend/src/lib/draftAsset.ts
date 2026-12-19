import {request,type ApiRequestPath} from './api.ts';
import {waitForJobEvents} from './jobStatus.ts';
import {withRequestTimeout} from './requestTimeout.ts';

type AssetState={id:string;state:string};
type AssetReader<T>=(id:string,signal:AbortSignal)=>Promise<T>;
const meta=(id:string):ApiRequestPath=>`/assets/${encodeURIComponent(id)}/metadata`;
const readAsset=<T extends AssetState>(id:string,signal:AbortSignal)=>request<T>(meta(id),'GET',undefined,signal);

function checkId(id:string, actual:string){
 if(typeof actual!=='string'||id.toLowerCase()!==actual.toLowerCase())throw new Error('返回的文件编号与当前文件不一致。');
}

/** Uses the initial upload/check result, then fetches metadata only on a real terminal push. */
export async function waitForAssetReady<T extends AssetState>(
 asset:T,signal:AbortSignal,{read=readAsset<T>,timeoutMs=120_000}:{read?:AssetReader<T>;timeoutMs?:number}={}
):Promise<T>{
 signal.throwIfAborted();
 if(asset.state!=='processing')return asset;
 const event=await waitForJobEvents<{id:string;status:string}>(meta(asset.id),{
  signal,timeoutMs,
  onValue(value){checkId(asset.id,value.id);},
  // An unavailable stream is a recoverable UI error, not permission to poll
  // or to fetch a supposedly terminal asset without a terminal notification.
  read:async()=>{throw new Error('文件状态推送不可用，请手动重试。');},
 });
 checkId(asset.id,event.id);
 signal.throwIfAborted();
 const value=await withRequestTimeout(inner=>read(asset.id,inner),{signal,message:'读取附件最终状态超时，请重试。'});
 signal.throwIfAborted();
 checkId(asset.id,value.id);
 if(value.state==='processing')throw new Error('文件仍在处理，请稍后手动重试。');
 return {...asset,...value};
}

export function watchDraftAsset<T extends AssetState>(
 id:string,load:AssetReader<T>,onValue:(value:T)=>void,onError:(error:unknown)=>void
):()=>void{
 const controller=new AbortController(),signal=controller.signal;
 void(async()=>{
  try{
   const value=await withRequestTimeout(inner=>load(id,inner),{signal,message:'读取附件状态超时，请重试。'});
   if(signal.aborted)return;
   checkId(id,value.id);onValue(value);
   if(value.state==='processing'){
    const terminal=await waitForAssetReady(value,signal,{read:load});
    if(!signal.aborted)onValue(terminal);
   }
  }catch(error){if(!signal.aborted)onError(error);}
 })();
 return ()=>controller.abort();
}

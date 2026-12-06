import type {ApiRequestPath} from './openapi.generated';
export type {ApiPath,ApiMethodMap,ApiMethod,ApiRuntimePath,ApiRequestPath,OpenApiSchemaName,ErrorResponse} from './openapi.generated';
export type User={id:string;username:string;display_name:string;avatar_asset_id?:string|null;platform_role:string;permission_codes?:string[]};
export type Collection={id:string;name:string;kind:'course'|'resource';description:string;published:boolean;owner_id:string;owner_name?:string;owner_avatar_asset_id?:string|null;deleted?:boolean;open_at?:string|null;position?:number;allow_download?:boolean};
export type Course={id:string;deleted?:boolean;title:string;description:string;kind:'content'|'video'|'document'|'file';body_markdown:string;body_html:string;asset_id:string|null;subtitle_asset_id:string|null;revision:number;content_revision:number;position:number;chapter:string;reading_seconds:number;completion_ratio:number};
export type Asset={id:string;url:string;name?:string;media_type:string;state:string;size:number;metadata:Record<string,unknown>;preview_ready?:boolean};
export class ApiError extends Error{constructor(message:string,public status:number){super(message);this.name='ApiError';}}

export function notifyAccessModeChanged(){
 window.dispatchEvent(new Event('access-mode-changed'));
 try{localStorage.setItem('smartcourse-access-mode-changed',String(Date.now()));}catch{}
 try{const channel=new BroadcastChannel('smartcourse-access-mode');channel.postMessage('changed');channel.close();}catch{}
}

let mfaChallengeHandler:(()=>Promise<void>)|null=null;
export function setMfaChallengeHandler(handler:(()=>Promise<void>)|null){mfaChallengeHandler=handler;}

export async function authorizedFetch(path:string,init:RequestInit):Promise<Response>{
 const send=()=>fetch('/api/v1'+path,init);
 let response=await send();
 if(response.status===428&&['GET','HEAD','OPTIONS'].includes((init.method||'GET').toUpperCase())){
  notifyAccessModeChanged();
 }else if(response.status===428&&mfaChallengeHandler&&!path.startsWith('/me/mfa')){
  await mfaChallengeHandler();
  if(init.signal?.aborted)throw new DOMException('操作已取消','AbortError');
  response=await send();
 }
 return response;
}

export async function request<T=any>(path:ApiRequestPath,method='GET',body?:unknown,signal?:AbortSignal):Promise<T>{
 const form=body instanceof FormData;
 const response=await authorizedFetch(path,{method,signal,headers:body===undefined||form?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:form?body:JSON.stringify(body)});
 if(!response.ok){if(response.status===423)notifyAccessModeChanged();const value=await response.json().catch(()=>({}));throw new ApiError(value.error||`请求失败 (${response.status})`,response.status);}
 return response.status===204?null:response.json();
}
export async function streamAssistant(
 path:ApiRequestPath,
 body:unknown,
 onEvent:(event:string,data:any)=>void,
 signal?:AbortSignal
):Promise<void>{
 const response=await authorizedFetch(path,{method:'POST',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 if(!response.ok){
  if(response.status===423)notifyAccessModeChanged();
  const value=await response.json().catch(()=>({}));
  throw new ApiError(value.error||`请求失败 (${response.status})`,response.status);
 }
 if(!response.body)throw new Error('当前浏览器无法读取流式 AI 回复。');
 const reader=response.body.getReader(),decoder=new TextDecoder();
 let buffer='';
 const emit=(block:string)=>{
  if(!block.trim())return;
  let event='message';
  const data:string[]=[];
  for(const line of block.split(/\r?\n/)){
   if(line.startsWith('event:'))event=line.slice(6).trim();
   else if(line.startsWith('data:'))data.push(line.slice(5).trimStart());
  }
  if(!data.length)return;
  const raw=data.join('\n');
  let value:any=raw;
  try{value=JSON.parse(raw);}catch{}
  onEvent(event,value);
 };
 while(true){
  const {done,value}=await reader.read();
  buffer+=decoder.decode(value||new Uint8Array(),{stream:!done});
  let index;
  while((index=buffer.indexOf('\n\n'))>=0){
   emit(buffer.slice(0,index));
   buffer=buffer.slice(index+2);
  }
  if(done)break;
 }
 if(buffer.trim())emit(buffer);
}
function multipartUpload(file:File,lossless:boolean,onProgress:(percent:number)=>void,signal?:AbortSignal):Promise<Asset>{
 return new Promise((resolve,reject)=>{
  const xhr=new XMLHttpRequest(),data=new FormData();
  data.append('lossless',String(lossless));data.append('file',file);
  xhr.open('POST','/api/v1/assets');
  xhr.upload.onprogress=event=>{if(event.lengthComputable)onProgress(event.loaded/event.total*100);};
  xhr.onload=()=>{
   let value:any={};try{value=JSON.parse(xhr.responseText||'{}');}catch{}
   if(xhr.status>=200&&xhr.status<300){onProgress(100);resolve(value);}
   else{if(xhr.status===423)notifyAccessModeChanged();reject(new ApiError(value.error||`请求失败 (${xhr.status})`,xhr.status));}
  };
  xhr.onerror=()=>reject(new Error('上传连接中断，请重试。'));
  xhr.onabort=()=>reject(new DOMException('操作已取消','AbortError'));
  if(signal){if(signal.aborted){reject(new DOMException('操作已取消','AbortError'));return;}signal.addEventListener('abort',()=>xhr.abort(),{once:true});}
  xhr.send(data);
 });
}
type DirectUpload={mode:'s3'|'proxy';id:string;chunks:number;chunk_size:number;received:number[]};
function readUploadKey(key:string){try{return localStorage.getItem(key);}catch{return null;}}
function saveUploadKey(key:string,value:string|null){try{if(value)localStorage.setItem(key,value);else localStorage.removeItem(key);}catch{}}
function directPart(url:string,part:Blob,onProgress:(n:number)=>void,signal?:AbortSignal):Promise<void>{
 return new Promise((resolve,reject)=>{
  if(signal?.aborted){reject(new DOMException('操作已取消','AbortError'));return;}
  const xhr=new XMLHttpRequest();
  xhr.open('PUT',url);xhr.withCredentials=false;
  const abort=()=>xhr.abort();
  const finish=()=>signal?.removeEventListener('abort',abort);
  xhr.upload.onprogress=event=>{if(event.lengthComputable)onProgress(event.loaded/event.total);};
  xhr.onload=()=>{finish();if(xhr.status>=200&&xhr.status<300)resolve();else reject(new Error('S3 上传失败'));};
  xhr.onerror=()=>{finish();reject(new Error('S3 跨域连接失败'));};
  xhr.onabort=()=>{finish();reject(new DOMException('操作已取消','AbortError'));};
  signal?.addEventListener('abort',abort,{once:true});xhr.send(part);
 });
}
async function uploadDirect(file:File,lossless:boolean,onProgress?:(percent:number)=>void,signal?:AbortSignal):Promise<Asset|null>{
 const key='smartcourse-s3-upload:'+JSON.stringify([file.name,file.size,file.lastModified,lossless]);
 let state:DirectUpload|null=null;
 const existing=readUploadKey(key);
 if(existing){
  try{state=await request<DirectUpload>(`/storage/uploads/${existing}`,'GET',undefined,signal);}
  catch(error){if(signal?.aborted||!(error instanceof ApiError)||![403,404,410].includes(error.status))throw error;saveUploadKey(key,null);}
 }
 if(!state){
  state=await request<DirectUpload>('/storage/uploads','POST',{name:file.name,size:file.size,lossless},signal);
  if(state.mode==='proxy')return null;
  saveUploadKey(key,state.id);
 }
 const received=new Set(state.received);
 let proxyOnly=false;
 for(let position=0;position<state.chunks;position++){
  if(!received.has(position)){
   const path='/storage/uploads/'+state.id+'/parts/'+position;
   const start=position*state.chunk_size,part=file.slice(start,Math.min(file.size,start+state.chunk_size));
   if(!proxyOnly){
    try{
     const signed=await request<{url:string}>(path as ApiRequestPath,'POST',{},signal);
     await directPart(signed.url,part,n=>onProgress?.((start+n*part.size)/file.size*100),signal);
    }catch(error){
     if(signal?.aborted)throw error;
     if(error instanceof ApiError&&[401,403,404,410,423,428].includes(error.status)){
      if([404,410].includes(error.status))saveUploadKey(key,null);
      throw error;
     }
     proxyOnly=true;
    }
   }
   if(proxyOnly){
    const response=await authorizedFetch(path,{method:'PUT',signal,headers:{'Content-Type':'application/octet-stream'},body:part});
    if(!response.ok){if(response.status===423)notifyAccessModeChanged();const value=await response.json().catch(()=>({}));if([404,410].includes(response.status))saveUploadKey(key,null);throw new ApiError(value.error||'分片上传失败，请重新选择同一文件继续上传。',response.status);}
   }
  }
  onProgress?.(Math.min(file.size,(position+1)*state.chunk_size)/file.size*100);
 }
 try{
  const result=await request<Asset>(`/storage/uploads/${state.id}/complete`,'POST',{},signal);
  saveUploadKey(key,null);return result;
 }catch(error){
  if(error instanceof ApiError&&[404,410,422].includes(error.status)){
   saveUploadKey(key,null);
   if(error.status===422)await request(`/storage/uploads/${state.id}`,'DELETE').catch(()=>{});
  }
  throw error;
 }
}
export async function upload(file:File,lossless=false,onProgress?:(percent:number)=>void,signal?:AbortSignal):Promise<Asset>{
 const legacyKey='smartcourse-upload:'+JSON.stringify([file.name,file.size,file.lastModified]);
 if(!readUploadKey(legacyKey)){const direct=await uploadDirect(file,lossless,onProgress,signal);if(direct)return direct;}
 if(file.size>20*1024*1024&&!file.type.startsWith('image/')){
  const key=legacyKey;
  type UploadSession={id:string;received:number[];chunks:number;chunk_size:number;state?:string};
  let state:UploadSession|null=null;
  const existing=readUploadKey(key);
  if(existing){
   try{state=await request<UploadSession>(`/uploads/${existing}`,'GET',undefined,signal);}
   catch(error){
    if(signal?.aborted||!(error instanceof ApiError)||![403,404,410].includes(error.status))throw error;
    saveUploadKey(key,null);
   }
  }
  if(!state){
   state=await request<UploadSession>('/uploads','POST',{name:file.name,size:file.size},signal);
   saveUploadKey(key,state.id);
  }
  const session=state;
  try{
   const received=new Set<number>(session.received);
   if(session.state!=='completed'){
    for(let position=0;position<session.chunks;position++){
     if(!received.has(position)){
      const response=await authorizedFetch(`/uploads/${session.id}/chunks/${position}`,{method:'PUT',signal,headers:{'Content-Type':'application/octet-stream'},body:file.slice(position*session.chunk_size,Math.min(file.size,(position+1)*session.chunk_size))});
      if(!response.ok){
       if(response.status===423)notifyAccessModeChanged();
       const error=await response.json().catch(()=>({}));
       throw new ApiError(error.error||'分片上传失败，请重新选择同一文件继续上传。',response.status);
      }
     }
     onProgress?.((position+1)/session.chunks*100);
    }
   }
   const asset=await request<Asset>(`/uploads/${session.id}/complete`,'POST',{},signal);
   saveUploadKey(key,null);
   onProgress?.(100);
   return asset;
  }catch(error){
   if(error instanceof ApiError&&[403,404,410].includes(error.status))saveUploadKey(key,null);
   throw error;
  }
 }
 if(onProgress){
  try{return await multipartUpload(file,lossless,onProgress,signal);}
  catch(error){
   if(!(error instanceof ApiError)||error.status!==428||!mfaChallengeHandler||signal?.aborted)throw error;
   await mfaChallengeHandler();
   if(signal?.aborted)throw new DOMException('操作已取消','AbortError');
   return multipartUpload(file,lossless,onProgress,signal);
  }
 }
 const data=new FormData();data.append('lossless',String(lossless));data.append('file',file);return request<Asset>('/assets','POST',data,signal);
}

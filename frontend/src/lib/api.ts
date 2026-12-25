import {isVideoFile} from './videoEncodingPreferences.ts';
import type {ApiRequestPath} from './openapi.generated';
export type {ApiPath,ApiMethodMap,ApiMethod,ApiRuntimePath,ApiRequestPath,OpenApiSchemaName,ErrorResponse} from './openapi.generated';
export type User={id:string;username:string;display_name:string;email?:string;student_no?:string;avatar_asset_id?:string|null;platform_role:string;permission_codes?:string[]};
export type Collection={id:string;name:string;kind:'course'|'resource';description:string;published:boolean;owner_id:string;exclusive_class_id?:string|null;owner_name?:string;owner_username?:string|null;owner_avatar_asset_id?:string|null;deleted?:boolean;open_at?:string|null;position?:number;allow_download?:boolean};
import type {CourseBlock} from './courseBlocks';
export type Course={id:string;deleted?:boolean;title:string;description:string;kind:'content'|'video'|'document'|'file';body_markdown:string;body_html:string;asset_id:string|null;subtitle_asset_id:string|null;revision:number;content_revision:number;position:number;chapter:string;reading_seconds:number;completion_ratio:number;blocks?:CourseBlock[]|null};
export type Asset={id:string;url:string;name?:string;media_type:string;state:string;size:number;metadata:Record<string,unknown>;preview_ready?:boolean};
export class ApiError extends Error{constructor(message:string,public status:number){super(message);this.name='ApiError';}}

export function notifyAccessModeChanged(){
 window.dispatchEvent(new Event('access-mode-changed'));
 try{localStorage.setItem('smartcourse-access-mode-changed',String(Date.now()));}catch{}
 try{const channel=new BroadcastChannel('smartcourse-access-mode');channel.postMessage('changed');channel.close();}catch{}
}

let mfaChallengeHandler:(()=>Promise<void>)|null=null;
export function setMfaChallengeHandler(handler:(()=>Promise<void>)|null){mfaChallengeHandler=handler;}

const mfaSessionReplyPaths=new Set([
 '/me/mfa/verify/passkey/finish','/me/mfa/verify/totp','/me/mfa/verify/recovery',
 '/me/mfa/passkey/finish','/me/mfa/totp/finish',
]);
const pendingMfaSessionReplies=new Set<Promise<void>>();
// Only final server requests can rotate the cookie, not opening a dialog or waiting for the authenticator.
export async function waitForPendingMfaSessionReply(){
 const pending=Array.from(pendingMfaSessionReplies);
 if(!pending.length)return;
 let timer:number|undefined;
 try{
  await Promise.race([Promise.all(pending),new Promise<void>(resolve=>{timer=window.setTimeout(resolve,15000);})]);
 }finally{window.clearTimeout(timer);}
}

function waitForMfa(handler:()=>Promise<void>,signal?:AbortSignal|null):Promise<void>{
 const cancelled=()=>new DOMException('操作已取消','AbortError');
 if(signal?.aborted)return Promise.reject(cancelled());
 if(!signal)return handler();
 return new Promise((resolve,reject)=>{
  const cleanup=()=>signal.removeEventListener('abort',abort);
  const abort=()=>{cleanup();reject(cancelled());};
  signal.addEventListener('abort',abort,{once:true});
  Promise.resolve().then(()=>{
   if(signal.aborted)throw cancelled();
   return handler();
  }).then(()=>{cleanup();resolve();},error=>{cleanup();reject(error);});
 });
}

function errorMessage(raw:string,contentType:string|null,status:number,fallback:string):string{
 try{
  const value:unknown=JSON.parse(raw);
  if(value&&typeof value==='object'&&'error' in value&&typeof value.error==='string'&&value.error.trim())return value.error;
 }catch{
  if(status>=400&&status<500&&contentType?.split(';')[0].trim().toLowerCase()==='text/plain'&&raw.trim())return raw.trim();
 }
 return fallback;
}

export async function readApiError(response:Response,fallback=`请求失败 (${response.status})`):Promise<ApiError>{
 let raw='';
 try{raw=await response.text();}catch(error){if(error instanceof Error&&error.name==='AbortError')throw error;}
 return new ApiError(errorMessage(raw,response.headers.get('content-type'),response.status,fallback),response.status);
}

export async function authorizedFetch(path:string,init:RequestInit):Promise<Response>{
 const send=async()=>{try{return await fetch('/api/v1'+path,init);}catch(error){if(init.signal?.aborted||(error instanceof Error&&error.name==='AbortError'))throw error;throw new ApiError('无法连接服务器，请检查网络连接后重试。',0);}};
 const safe=['GET','HEAD','OPTIONS'].includes((init.method||'GET').toUpperCase());
 const reply=send();
 if(init.method?.toUpperCase()==='POST'&&mfaSessionReplyPaths.has(path)){
  // Resolves after response headers (and the browser's Set-Cookie), or on failure/abort.
  const settled=reply.then(()=>{},()=>{});
  pendingMfaSessionReplies.add(settled);
  void settled.then(()=>pendingMfaSessionReplies.delete(settled));
 }
 let response=await reply;
 if(response.status===428&&!safe&&mfaChallengeHandler&&!path.startsWith('/me/mfa')){
  await waitForMfa(mfaChallengeHandler,init.signal);
  if(init.signal?.aborted)throw new DOMException('操作已取消','AbortError');
  response=await send();
 }
 if(response.status===423||(response.status===428&&(safe||!path.startsWith('/me/mfa'))))notifyAccessModeChanged();
 return response;
}

export async function request<T=any>(path:ApiRequestPath,method='GET',body?:unknown,signal?:AbortSignal):Promise<T>{
 const form=body instanceof FormData;
 const response=await authorizedFetch(path,{method,signal,headers:body===undefined||form?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:form?body:JSON.stringify(body)});
 if(!response.ok)throw await readApiError(response);
 if(response.status===204)return null as T;
 try{return await response.json() as T;}
 catch(error){
  if(error instanceof TypeError)throw new ApiError('读取服务器响应时连接中断。',0);
  if(error instanceof SyntaxError)throw new ApiError(`服务器响应格式无效 (${response.status})`,response.status);
  throw error;
 }
}
export async function streamAssistant(
 path:ApiRequestPath,
 body:unknown,
 onEvent:(event:string,data:any)=>void,
 signal?:AbortSignal
):Promise<void>{
 const response=await authorizedFetch(path,{method:'POST',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 if(!response.ok)throw await readApiError(response);
 if(!response.body)throw new Error('当前浏览器无法读取流式 AI 回复。');
 const reader=response.body.getReader(),decoder=new TextDecoder();
 let buffer='',event='message';
 let data:string[]=[];
 const line=(value:string)=>{
  if(value===''){
   if(data.length){
    const raw=data.join('\n');
    let payload:any=raw;
    try{payload=JSON.parse(raw);}catch{}
    onEvent(event||'message',payload);
   }
   event='message';data=[];
   return;
  }
  if(value.startsWith(':'))return;
  const colon=value.indexOf(':');
  const field=colon<0?value:value.slice(0,colon);
  const content=colon<0?'':value.slice(colon+1).replace(/^ /,'');
  if(field==='event')event=content;
  else if(field==='data')data.push(content);
 };
 try{
  while(true){
   const {done,value}=await reader.read();
   buffer+=decoder.decode(value||new Uint8Array(),{stream:!done});
   let index;
   while((index=buffer.search(/[\r\n]/))>=0){
    if(!done&&buffer[index]==='\r'&&index===buffer.length-1)break;
    const length=buffer[index]==='\r'&&buffer[index+1]==='\n'?2:1;
    line(buffer.slice(0,index));
    buffer=buffer.slice(index+length);
   }
   if(done)break;
  }
 }catch(error){
  try{await reader.cancel(error);}catch{}
  throw error;
 }finally{reader.releaseLock();}
}
function multipartUpload(file:File,lossless:boolean,onProgress:(percent:number)=>void,signal?:AbortSignal,discussionClassId?:string):Promise<Asset>{
 return new Promise((resolve,reject)=>{
  const xhr=new XMLHttpRequest(),data=new FormData();
  data.append('lossless',String(lossless));data.append('file',file);
  xhr.open('POST','/api/v1/assets'+(discussionClassId?'?discussion_class_id='+encodeURIComponent(discussionClassId):''));
  xhr.upload.onprogress=event=>{if(event.lengthComputable)onProgress(event.loaded/event.total*100);};
  const abort=()=>xhr.abort();
  const finish=()=>signal?.removeEventListener('abort',abort);
  xhr.onload=()=>{
   finish();
   if(xhr.status>=200&&xhr.status<300){
    let value:Asset;
    try{
     value=JSON.parse(xhr.responseText);
     if(!value||typeof value.id!=='string')throw new Error('Invalid asset');
    }catch{reject(new ApiError(`服务器响应格式无效 (${xhr.status})`,xhr.status));return;}
    onProgress(100);resolve(value);
   }else{
    if(xhr.status===423)notifyAccessModeChanged();
    reject(new ApiError(errorMessage(xhr.responseText,xhr.getResponseHeader('content-type'),xhr.status,`请求失败 (${xhr.status})`),xhr.status));
   }
  };
  xhr.onerror=()=>{finish();reject(new Error('上传连接中断，请重试。'));};
  xhr.onabort=()=>{finish();reject(new DOMException('操作已取消','AbortError'));};
  if(signal?.aborted){reject(new DOMException('操作已取消','AbortError'));return;}
  signal?.addEventListener('abort',abort,{once:true});
  xhr.send(data);
 });
}
type DirectUpload={mode:'s3'|'proxy';id:string;chunks:number;chunk_size:number;received:number[]};
function receivedBytes(size:number,chunkSize:number,positions:Set<number>){
 let bytes=0;
 for(const position of positions)bytes+=Math.min(chunkSize,size-position*chunkSize);
 return bytes;
}
export type UploadPhase='compressing'|'checking'|'uploading';
function readUploadKey(key:string|null){if(!key)return null;try{return localStorage.getItem(key);}catch{return null;}}
function saveUploadKey(key:string|null,value:string|null,expected?:string){if(!key)return;try{if(value)localStorage.setItem(key,value);else if(expected===undefined||localStorage.getItem(key)===expected)localStorage.removeItem(key);}catch{}}
function resumableStorageAvailable(){try{localStorage.getItem('smartcourse-upload-v2');return true;}catch{return false;}}
function checkUploadCancelled(signal?:AbortSignal){if(signal?.aborted)throw new DOMException('操作已取消','AbortError');}
async function uploadContentDigest(file:File,signal?:AbortSignal,onProgress?:(percent:number)=>void,onPhase?:(phase:UploadPhase)=>void):Promise<string|null>{
 checkUploadCancelled(signal);
 if(!resumableStorageAvailable())return null;
 onPhase?.('checking');
 if(onPhase)onProgress?.(0);
 checkUploadCancelled(signal);
 const {createSHA256}=await import('hash-wasm');
 const digest=await createSHA256();
 const chunkSize=4*1024*1024;
 for(let offset=0;offset<file.size;offset+=chunkSize){
  checkUploadCancelled(signal);
  const bytes=await file.slice(offset,offset+chunkSize).arrayBuffer();
  checkUploadCancelled(signal);
  digest.update(new Uint8Array(bytes));
  if(onPhase)onProgress?.(Math.min(100,(offset+bytes.byteLength)/file.size*100));
 }
 checkUploadCancelled(signal);
 return digest.digest('hex');
}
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
async function uploadDirect(file:File,lossless:boolean,key:string|null,onProgress?:(percent:number)=>void,signal?:AbortSignal,discussionClassId?:string):Promise<Asset|null>{
 let state:DirectUpload|null=null;
 const existing=readUploadKey(key);
 if(existing){
  try{state=await request<DirectUpload>(`/storage/uploads/${existing}`,'GET',undefined,signal);}
  catch(error){if(signal?.aborted||!(error instanceof ApiError)||![403,404,410].includes(error.status))throw error;saveUploadKey(key,null,existing);}
 }
 if(!state){
  state=await request<DirectUpload>('/storage/uploads','POST',{name:file.name,size:file.size,lossless,discussion_class_id:discussionClassId},signal);
  if(state.mode==='proxy')return null;
  saveUploadKey(key,state.id);
 }
 const received=new Set(state.received);
 let uploadedBytes=receivedBytes(file.size,state.chunk_size,received);
 if(uploadedBytes)onProgress?.(uploadedBytes/file.size*100);
 let proxyOnly=false;
 for(let position=0;position<state.chunks;position++){
  if(received.has(position))continue;
  const path='/storage/uploads/'+state.id+'/parts/'+position;
  const start=position*state.chunk_size,part=file.slice(start,Math.min(file.size,start+state.chunk_size));
  if(!proxyOnly){
   try{
    const signed=await request<{url:string}>(path as ApiRequestPath,'POST',{},signal);
    await directPart(signed.url,part,n=>onProgress?.((uploadedBytes+n*part.size)/file.size*100),signal);
   }catch(error){
    if(signal?.aborted)throw error;
    if(error instanceof ApiError&&[401,403,404,410,423,428].includes(error.status)){
     if([404,410].includes(error.status))saveUploadKey(key,null,state.id);
     throw error;
    }
    proxyOnly=true;
   }
  }
  if(proxyOnly){
   const response=await authorizedFetch(path,{method:'PUT',signal,headers:{'Content-Type':'application/octet-stream'},body:part});
   if(!response.ok){if([404,410].includes(response.status))saveUploadKey(key,null,state.id);throw await readApiError(response,'分片上传失败，请重新选择同一文件继续上传。');}
  }
  uploadedBytes+=part.size;
  onProgress?.(uploadedBytes/file.size*100);
 }
 try{
  const result=await request<Asset>(`/storage/uploads/${state.id}/complete`,'POST',{},signal);
  saveUploadKey(key,null,state.id);return result;
 }catch(error){
  if(error instanceof ApiError&&[404,410,422].includes(error.status)){
   saveUploadKey(key,null,state.id);
   if(error.status===422)await request(`/storage/uploads/${state.id}`,'DELETE').catch(()=>{});
  }
  throw error;
 }
}
export async function upload(file:File,lossless=false,onProgress?:(percent:number)=>void,signal?:AbortSignal,attachmentLimit?:number,discussionClassId?:string,onPhase?:(phase:UploadPhase)=>void,optimizeVideo=true):Promise<Asset>{
 const source=await uploadRaw(file,lossless,onProgress,signal,attachmentLimit,discussionClassId,onPhase);
 if(!optimizeVideo||!isVideoFile(file)||!source.media_type?.startsWith('video/'))return source;
 const policy=await request<{upload_max_mib:number}>('/me','GET',undefined,signal);
 const maximum=Math.min(attachmentLimit??Infinity,policy.upload_max_mib*1024*1024);
 const {optimizeUploadedVideo}=await import('./videoUploadOptimization.ts');
 return optimizeUploadedVideo(source,maximum,onProgress,signal,onPhase);
}

async function uploadRaw(file:File,lossless=false,onProgress?:(percent:number)=>void,signal?:AbortSignal,attachmentLimit?:number,discussionClassId?:string,onPhase?:(phase:UploadPhase)=>void):Promise<Asset>{
 checkUploadCancelled(signal);
 if(file.size===0)throw new Error('文件不能为空。');
 const image=/^image\//i.test(file.type)||/\.(avif|jpe?g|png|webp|gif|bmp|tiff?|heic|heif|ico|svg)$/i.test(file.name);
 const video=isVideoFile(file);
 if(attachmentLimit!==undefined||image||video){
  const policy=await request<{upload_max_mib:number}>('/me','GET',undefined,signal);
  const maximum=Math.min(attachmentLimit??Infinity,policy.upload_max_mib*1024*1024);
  if(!Number.isFinite(maximum)||maximum<1)throw new Error('无法读取附件大小限制。');
  if(image||(video&&file.size>maximum)){
   onPhase?.('compressing');
   const {prepareMedia}=await import('./mediaCompression');
   file=await prepareMedia(file,maximum,lossless,signal,onProgress);
  }
  if(file.size>maximum)throw new Error(`附件不能超过 ${maximum/1024/1024} MiB。`);
 }
 const digest=await uploadContentDigest(file,signal,onProgress,onPhase);
 onPhase?.('uploading');
 if(onPhase)onProgress?.(0);
 const legacyKey=digest===null?null:'smartcourse-upload-v2:'+JSON.stringify([file.name,file.size,digest,discussionClassId??null]);
 const directKey=digest===null?null:'smartcourse-s3-upload-v2:'+JSON.stringify([file.name,file.size,digest,lossless,discussionClassId??null]);
 if(!readUploadKey(legacyKey)){const direct=await uploadDirect(file,lossless,directKey,onProgress,signal,discussionClassId);if(direct)return direct;}
 if(file.size>20*1024*1024&&!file.type.startsWith('image/')){
  const key=legacyKey;
  type UploadSession={id:string;received:number[];chunks:number;chunk_size:number;state?:string};
  let state:UploadSession|null=null;
  const existing=readUploadKey(key);
  if(existing){
   try{state=await request<UploadSession>(`/uploads/${existing}`,'GET',undefined,signal);}
   catch(error){
    if(signal?.aborted||!(error instanceof ApiError)||![403,404,410].includes(error.status))throw error;
    saveUploadKey(key,null,existing);
   }
  }
  if(!state){
   state=await request<UploadSession>('/uploads','POST',{name:file.name,size:file.size,discussion_class_id:discussionClassId},signal);
   saveUploadKey(key,state.id);
  }
  const session=state;
  try{
   const received=new Set<number>(session.received);
   if(session.state!=='completed'){
    let uploadedBytes=receivedBytes(file.size,session.chunk_size,received);
    if(uploadedBytes)onProgress?.(uploadedBytes/file.size*100);
    for(let position=0;position<session.chunks;position++){
     if(received.has(position))continue;
     const part=file.slice(position*session.chunk_size,(position+1)*session.chunk_size);
     const response=await authorizedFetch(`/uploads/${session.id}/chunks/${position}`,{method:'PUT',signal,headers:{'Content-Type':'application/octet-stream'},body:part});
     if(!response.ok)throw await readApiError(response,'分片上传失败，请重新选择同一文件继续上传。');
     uploadedBytes+=part.size;
     onProgress?.(uploadedBytes/file.size*100);
    }
   }
   const asset=await request<Asset>(`/uploads/${session.id}/complete`,'POST',{},signal);
   saveUploadKey(key,null,session.id);
   onProgress?.(100);
   return asset;
  }catch(error){
   if(error instanceof ApiError&&[403,404,410,422].includes(error.status))saveUploadKey(key,null,session.id);
   throw error;
  }
 }
 if(onProgress){
  try{return await multipartUpload(file,lossless,onProgress,signal,discussionClassId);}
  catch(error){
   if(!(error instanceof ApiError)||error.status!==428||signal?.aborted)throw error;
   if(!mfaChallengeHandler){notifyAccessModeChanged();throw error;}
   await waitForMfa(mfaChallengeHandler,signal);
   checkUploadCancelled(signal);
   try{return await multipartUpload(file,lossless,onProgress,signal,discussionClassId);}
   catch(retryError){
    if(retryError instanceof ApiError&&retryError.status===428&&!signal?.aborted)notifyAccessModeChanged();
    throw retryError;
   }
  }
 }
 const data=new FormData();data.append('lossless',String(lossless));data.append('file',file);return request<Asset>(discussionClassId?`/assets?discussion_class_id=${encodeURIComponent(discussionClassId)}`:'/assets','POST',data,signal);
}

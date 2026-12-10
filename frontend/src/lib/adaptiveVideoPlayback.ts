import {request,type ApiRequestPath} from './api';
import {proxyAssetUrl,mediaRetryPosition} from './assetMedia';
import {normalizeVideoCodec,readVideoCodec,shouldTrySoftwareDecode} from './videoCodec';

const maximumSoftwareInput=500*1024*1024;
const assetPath=/^\/api\/v1\/assets\/([0-9a-f-]{36})$/i;
type PlaybackOptions={codec?:unknown;onStatus?:(message:string)=>void;onFailure?:(position:number|null)=>void;};
let softwareQueue:Promise<unknown>=Promise.resolve();

function enqueueSoftware<T>(signal:AbortSignal,work:()=>Promise<T>):Promise<T>{
 const next=softwareQueue.then(()=>{signal.throwIfAborted();return work();});
 softwareQueue=next.then(()=>{},()=>{});
 return next;
}
async function readRange(source:string,offset:number,length:number,signal:AbortSignal):Promise<Uint8Array>{
 const response=await fetch(source,{signal,headers:{Range:'bytes='+offset+'-'+(offset+length-1)}});
 if(!response.ok||!response.body||(offset!==0&&response.status!==206)){
  await response.body?.cancel().catch(()=>{});
  return new Uint8Array();
 }
 if(response.status===206){
  const contentRange=response.headers.get('Content-Range');
  if(contentRange&&!contentRange.startsWith('bytes '+offset+'-')){
   await response.body.cancel().catch(()=>{});
   return new Uint8Array();
  }
 }
 const reader=response.body.getReader(),buffer=new Uint8Array(length);
 let filled=0;
 try{
  while(filled<length){
   const {done,value}=await reader.read();
   if(done)break;
   const part=value.subarray(0,length-filled);
   buffer.set(part,filled);filled+=part.length;
  }
  return buffer.subarray(0,filled);
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
async function identifyCodec(source:string,codecHint:unknown,signal:AbortSignal):Promise<string|undefined>{
 const hint=normalizeVideoCodec(codecHint);
 if(hint)return hint;
 try{
  const url=new URL(source,location.href),match=url.origin===location.origin?assetPath.exec(url.pathname):null;
  if(match){
   try{
    const value=await request(('/assets/'+match[1]+'/metadata') as ApiRequestPath,'GET',undefined,signal);
    const codec=normalizeVideoCodec(value?.metadata?.codec);
    if(codec)return codec;
   }catch{signal.throwIfAborted();}
  }
  const probe=async (url:string)=>readVideoCodec((offset,length)=>readRange(url,offset,length,signal));
  try{
   const codec=await probe(source);
   if(codec)return codec;
  }catch{signal.throwIfAborted();}
  const proxy=proxyAssetUrl(source);
  return proxy?await probe(proxy):undefined;
 }catch{return undefined;}
}
async function downloadForSoftware(source:string,signal:AbortSignal):Promise<File>{
 const read=async (url:string)=>{
  const response=await fetch(url,{signal});
  if(!response.ok||!response.body){await response.body?.cancel().catch(()=>{});throw new Error('无法读取原视频。');}
  const length=Number(response.headers.get('Content-Length')||0);
  if(length>maximumSoftwareInput){
   await response.body.cancel().catch(()=>{});
   throw new Error('客户端软件解码仅处理 500 MiB 以内的视频。');
  }
  const reader=response.body.getReader(),parts:BlobPart[]=[];
  let total=0;
  try{
   for(;;){
    const {done,value}=await reader.read();if(done)break;
    total+=value.byteLength;
    if(total>maximumSoftwareInput)throw new Error('客户端软件解码仅处理 500 MiB 以内的视频。');
    parts.push(value.slice().buffer as ArrayBuffer);
   }
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  if(!total)throw new Error('视频文件为空。');
  return new File(parts,'video.mp4',{type:response.headers.get('Content-Type')||'video/mp4'});
 };
 try{return await read(source);}
 catch(error){
  signal.throwIfAborted();
  if(error instanceof Error&&error.message.includes('500 MiB'))throw error;
  const proxy=proxyAssetUrl(source);
  if(!proxy)throw error;
  return read(proxy);
 }
}

export function attachAdaptivePlayback(video:HTMLVideoElement,source:string,options:PlaybackOptions={},load=true):()=>void{
 const controller=new AbortController(),signal=controller.signal;
 let actualSource=source,objectUrl:string|undefined;
 let stage:'native'|'checking'|'converting'|'converted'|'failed'='native';
 let position:number|null=null,wantsPlayback=!video.paused,loggedNative=false;
 const codecPromise=identifyCodec(source,options.codec,signal);
 const status=(message:string)=>{if(!signal.aborted)options.onStatus?.(message);};
 const log=(codec:string|undefined,decoder:string,extra:Record<string,unknown>={})=>{
  if(!signal.aborted)console.info('[video playback]',{codec:codec??'unknown',decoder,...extra});
 };
 function replaceSource(next:string){
  position=mediaRetryPosition(position,video);
  actualSource=next;video.src=next;video.load();
 }
 function fail(error:unknown){
  if(signal.aborted)return;
  stage='failed';
  const message=error instanceof Error?error.message:String(error);
  void codecPromise.then(codec=>log(codec,'unavailable',{message}));
  status(message);options.onFailure?.(mediaRetryPosition(position,video));
 }
 function loaded(){
  if(stage!=='native'||loggedNative)return;
  loggedNative=true;
  void codecPromise.then(codec=>{if(stage==='native')log(codec,'native-browser');});
 }
 function play(){wantsPlayback=true;}
 function pause(){if(!video.error&&stage!=='checking'&&stage!=='converting')wantsPlayback=false;}
 function metadata(){
  if(position!==null){
   const previous=position;position=null;
   if(Number.isFinite(video.duration)&&previous<video.duration){
    try{video.currentTime=previous;}catch{}
   }
  }
  if(wantsPlayback&&(stage==='converted'||actualSource!==source))void video.play().catch(()=>{});
 }
 async function recover(errorCode:number|undefined){
  if(signal.aborted||stage==='checking'||stage==='converting'||stage==='failed')return;
  if(stage==='converted'){fail(new Error('客户端生成的兼容视频无法播放。'));return;}
  stage='checking';
  const codec=await codecPromise;
  if(signal.aborted)return;
  const software=shouldTrySoftwareDecode(codec,errorCode);
  const proxy=proxyAssetUrl(actualSource);
  if(proxy){
   stage='native';loggedNative=false;replaceSource(proxy);return;
  }
  if(!software){fail(new Error('当前设备无法播放此视频。'));return;}
  stage='converting';
  position=mediaRetryPosition(position,video);
  log(codec,'wasm-ffmpeg-software',{state:'preparing',playbackCodec:'vp9'});
  status('正在等待 H.265 客户端软件解码…');
  try{
   if(!globalThis.crossOriginIsolated||typeof SharedArrayBuffer==='undefined')throw new Error('当前浏览器环境无法启用 H.265 软件解码：需要跨源隔离和 SharedArrayBuffer。');
   const output=await enqueueSoftware(signal,async()=>{
    status('正在读取 H.265 视频…');
    const file=await downloadForSoftware(actualSource,signal);
    signal.throwIfAborted();
    const {encodeVideoInWorkspace}=await import('./browserEncodingClient');
    return encodeVideoInWorkspace(file,24,5,value=>status('正在软件解码并生成本地播放数据 · '+Math.round(value)+'%'),signal,undefined,undefined,'hevc-playback');
   });
   signal.throwIfAborted();
   objectUrl=URL.createObjectURL(output);
   stage='converted';
   log(codec,'wasm-ffmpeg-software',{state:'ready',playbackCodec:'vp9'});
   status('');replaceSource(objectUrl);
  }catch(error){if(!signal.aborted)fail(error);}
 }
 const error=()=>{void recover(video.error?.code);};
 video.addEventListener('loadeddata',loaded);
 video.addEventListener('loadedmetadata',metadata);
 video.addEventListener('play',play);video.addEventListener('pause',pause);
 video.addEventListener('error',error);
 if(load){video.src=source;video.load();}
 if(video.readyState>=2)loaded();
 if(video.error)error();
 return ()=>{
  controller.abort();
  video.removeEventListener('loadeddata',loaded);video.removeEventListener('loadedmetadata',metadata);
  video.removeEventListener('play',play);video.removeEventListener('pause',pause);video.removeEventListener('error',error);
  video.pause();
  if(objectUrl)URL.revokeObjectURL(objectUrl);
 };
}

/** Apply the same playback policy to videos supplied by sanitized HTML. */
export function installEmbeddedVideoPlayback(root:HTMLElement):()=>void{
 const sessions=new Map<HTMLVideoElement,()=>void>();
 function attach(video:HTMLVideoElement){
  if(video.hasAttribute('data-adaptive-video')||sessions.has(video))return;
  const source=video.getAttribute('src')||video.currentSrc||video.querySelector('source[src]')?.getAttribute('src');
  if(!source)return;
  const note=document.createElement('p');note.className='muted';note.setAttribute('role','status');note.hidden=true;
  video.after(note);
  const dispose=attachAdaptivePlayback(video,source,{onStatus:message=>{note.textContent=message;note.hidden=!message;}},false);
  sessions.set(video,()=>{dispose();note.remove();});
 }
 function visit(node:Node){
  if(node instanceof HTMLVideoElement)attach(node);
  if(node instanceof Element)node.querySelectorAll('video').forEach(attach);
 }
 visit(root);
 const observer=new MutationObserver(records=>{
  for(const [video,dispose] of sessions)if(!root.contains(video)){dispose();sessions.delete(video);}
  for(const record of records)for(const node of record.addedNodes)visit(node);
 });
 observer.observe(root,{childList:true,subtree:true});
 return ()=>{observer.disconnect();for(const dispose of sessions.values())dispose();sessions.clear();};
}

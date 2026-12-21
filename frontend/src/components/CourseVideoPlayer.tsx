import {forwardRef,useEffect,useImperativeHandle,useRef,useState,type RefObject} from 'react';
import {request} from '../lib/api';
import {waitForJobEvents} from '../lib/jobStatus';
import {mediaRetryPosition,retryAssetMedia} from '../lib/assetMedia';
import AdaptiveVideo from './AdaptiveVideo';
import {ResizableCourseVideo} from './EmbeddedViewportResize';
import {ErrorMessage} from './ui';

type Compatibility={status:string;url?:string};
type CompatibilityEvent={status:'running'|'completed'|'failed'|'cancelled';compatibility:Compatibility};
function compatibilityEvent(value:Compatibility):CompatibilityEvent{
 const status=value.status==='ready'?'completed':value.status==='processing'?'running':value.status==='missing'?'cancelled':'failed';
 return {status,compatibility:value};
}
type Props={
 assetId:string;subtitleId?:string|null;title?:string;codec?:unknown;
 allowCompatibility:boolean;showReload?:boolean;trackVideoProgress?:boolean;
 retryPositionRef?:RefObject<number|null>;
};
const speeds=[0.5,0.75,1,1.25,1.5,1.75,2];
const assetSrc=(id:string)=>'/api/v1/assets/'+encodeURIComponent(id);
const compatibleSrc=/^\/api\/v1\/assets\/[0-9a-z_-]{1,96}$/i;

// Both the legacy lesson and each ordered video block mount a separate player
// keyed by asset. Learning offsets belong to the legacy lesson, not this player.
const CourseVideoPlayer=forwardRef<HTMLVideoElement,Props>(function CourseVideoPlayer({
 assetId,subtitleId,title,codec,allowCompatibility,showReload=false,trackVideoProgress=false,retryPositionRef,
},ref){
 const element=useRef<HTMLVideoElement>(null);
 const localRetryPosition=useRef<number|null>(null),position=retryPositionRef??localRetryPosition;
 const pending=useRef<AbortController|null>(null);
 const [src,setSrc]=useState(()=>assetSrc(assetId)),[revision,setRevision]=useState(0),[rate,setRate]=useState(1);
 const [failed,setFailed]=useState(false),[state,setState]=useState<'idle'|'requesting'|'processing'|'failed'>('idle');
 const [error,setError]=useState('');
 const converting=state==='requesting'||state==='processing';
 const compatibilityPath=`/assets/${encodeURIComponent(assetId)}/compatibility` as const;
 useImperativeHandle(ref,()=>element.current!,[]);
 useEffect(()=>()=>{pending.current?.abort();pending.current=null;},[assetId,allowCompatibility]);

 function rememberPosition(){
  if(element.current)position.current=mediaRetryPosition(position.current,element.current);
 }
 function applyCompatibility(value:Compatibility){
  if(value.status==='ready'&&value.url&&compatibleSrc.test(value.url)){
   rememberPosition();
   setSrc(value.url);setRevision(n=>n+1);setFailed(false);setState('idle');setError('');return false;
  }
  if(value.status==='processing'){setState('processing');return true;}
  setState('failed');
  setError(value.status==='missing'?'兼容视频任务已停止，请重新生成。':'兼容视频生成失败，请稍后重试。');
  return false;
 }
 async function requestCompatibility(){
  if(!allowCompatibility||pending.current||converting)return;
  const controller=new AbortController();pending.current=controller;
  setError('');setState('requesting');
  try{
   const status=await request<Compatibility>(compatibilityPath,'POST',{},controller.signal);
   if(controller.signal.aborted)return;
   if(!applyCompatibility(status))return;
   // Compatibility tasks are shared across viewers. Use the source asset's
   // subscription (same ACL as GET), never somebody else's private job ID.
   const terminal=await waitForJobEvents<CompatibilityEvent>(compatibilityPath,{
    signal:controller.signal,
    read:async(path,_method,_body,signal)=>compatibilityEvent(await request<Compatibility>(path,'GET',undefined,signal)),
   });
   if(!controller.signal.aborted)applyCompatibility(terminal.compatibility??{status:'failed'});
  }catch(e){
   if(!controller.signal.aborted){setState('failed');setError((e as Error).message);}
  }finally{
   if(pending.current===controller)pending.current=null;
  }
 }
 return <>
  <ResizableCourseVideo label={title?title+'视频高度':'调整视频高度'}>
  <AdaptiveVideo ref={element} className="course-video" controls playsInline crossOrigin="anonymous" aria-label={title}
   preload={showReload?'none':undefined} src={src} revision={revision} codec={src===assetSrc(assetId)?codec:undefined}
   onPlaybackError={last=>{if(last!==null)position.current=last;setFailed(true);}}
   onLoadedMetadata={event=>{
    const video=event.currentTarget;video.playbackRate=rate;
    if(position.current!==null){
     const saved=position.current;position.current=null;
     if(saved<video.duration)video.currentTime=saved;
    }
    setFailed(false);
   }}>
   {subtitleId&&<track kind="subtitles" srcLang="zh" label="课程字幕" src={assetSrc(subtitleId)}
    onError={event=>retryAssetMedia(event.currentTarget)} default/>}
  </AdaptiveVideo>
  </ResizableCourseVideo>
  <div className="video-controls">
   <label>播放速度<select aria-label="播放速度" value={rate} onChange={event=>{
    const next=Number(event.target.value);setRate(next);if(element.current)element.current.playbackRate=next;
   }}>{speeds.map(speed=><option key={speed} value={speed}>{speed}×</option>)}</select></label>
   {trackVideoProgress&&<span className="muted">断点续播和有效观看区间会按实际播放位置计算。</span>}
  </div>
  {failed&&(showReload||allowCompatibility)&&<div className="upload-box">
   <p role="status">{allowCompatibility?'当前设备无法播放此视频，可以生成同分辨率的 H.264/AAC 兼容版本。':'当前无法播放此视频。'}</p>
   {showReload&&<button type="button" className="secondary" disabled={converting} onClick={()=>{
    rememberPosition();setFailed(false);setState('idle');setError('');setRevision(n=>n+1);
   }}>重新加载视频</button>}
   {allowCompatibility&&<button type="button" className="secondary" disabled={converting} aria-busy={converting}
    onClick={()=>void requestCompatibility()}>{state==='requesting'?'正在创建兼容任务…':state==='processing'?'正在生成兼容版本…':state==='failed'?'重新生成兼容版本':'生成兼容版本'}</button>}
   <ErrorMessage message={error}/>
  </div>}
 </>;
});
export default CourseVideoPlayer;

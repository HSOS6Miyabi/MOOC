import {useContext,useEffect,useRef,useState,useMemo,lazy,Suspense} from 'react';
import {CheckCircle2,Clock,Download} from 'lucide-react';
import {ApiError,authorizedFetch,request,type Collection,type Course} from '../lib/api';
import {Panel,ErrorMessage} from './ui';
import CourseVideoPlayer from './CourseVideoPlayer';
import {ResizableCourseText,ResizableCourseVideo} from './EmbeddedViewportResize';
import CourseWorksheetPreview from './CourseWorksheetPreview';
import AdaptiveVideo from './AdaptiveVideo';
import {isPowerPointMediaType,powerpointPresentationAction} from './PowerPointPresentation';
import PublishedCourseReader,{hasPublishedCourseBlocks,type PublishedCourseBlock} from './PublishedCourseReader';
import {CurrentAvatarContext} from './UserAvatar';
import {assetHtml,retryAssetMedia} from '../lib/assetMedia';
import {LearningEvents} from '../lib/learningEvents';
import {LearningResume} from '../lib/learningResume';
import {withRequestTimeout} from '../lib/requestTimeout';
import {courseReaderAccess,externalImagesForVerifiedCollection} from '../lib/courseReaderAccess';
const PdfViewer=lazy(()=>import('./PdfViewer'));
type Progress={completed:boolean;active_seconds:number;watched_ratio:number;last_position:number};
type LearningProps={course:Course;classId:string;collectionId?:string;allowDownload?:boolean;trackProgress?:boolean;allowExternalImages?:boolean};
type WithBlocks=Course&{blocks?:PublishedCourseBlock[]|null};
type CourseAccess={course:WithBlocks;allowDownload:boolean;allowExternalImages:boolean};
const courseBlocks=(course:Course)=>(course as WithBlocks).blocks;

export default function LearningContent(props:LearningProps){
 const {userId}=useContext(CurrentAvatarContext);
 const mode=courseReaderAccess(courseBlocks(props.course),props.collectionId,props.allowExternalImages);
 if(mode==='managed-only')return <LearningPane {...props} allowExternalImages={false}/>;
 if(mode==='unavailable'||!props.collectionId)return <Panel><ErrorMessage message="课程内容已不可访问。"/></Panel>;
 return <AuthorizedPublishedCourse key={JSON.stringify([userId,props.classId,props.collectionId,props.course.id])}
  {...props} collectionId={props.collectionId}/>;
}

function AuthorizedPublishedCourse({course,classId,collectionId,allowDownload,trackProgress}:LearningProps&{collectionId:string}){
 const [access,setAccess]=useState<CourseAccess|null>(null),[failed,setFailed]=useState(false),[retry,requestAgain]=useState(0);
 const accessMode=useRef<'unknown'|'normal'|'blocked'>('unknown');
 const [streamBlocked,setStreamBlocked]=useState(false);
 useEffect(()=>{
  const life=new AbortController();
  let pending:AbortController|undefined;
  async function verify(){
   if(life.signal.aborted||accessMode.current==='blocked')return;
   pending?.abort();
   const check=new AbortController();pending=check;
   try{
    const data=await withRequestTimeout(async signal=>{
     const encodedCollection=encodeURIComponent(collectionId),encodedClass=encodeURIComponent(classId);
     const [itemResponse,collectionResponse]=await Promise.all([
      authorizedFetch(`/collections/${encodedCollection}/items?class_id=${encodedClass}&item_id=${encodeURIComponent(course.id)}`,{method:'GET',cache:'no-store',signal}),
      authorizedFetch(`/classes/${encodedClass}/collections`,{method:'GET',cache:'no-store',signal}),
     ]);
     if(!itemResponse.ok||!collectionResponse.ok)throw new Error('unavailable');
     return await Promise.all([itemResponse.json(),collectionResponse.json()]) as [{items:WithBlocks[]},{items:Collection[]}];
    },{signal:check.signal});
    const [items,collections]=data;
    const item=items.items.find(item=>item.id===course.id&&!item.deleted),collection=collections.items.find(item=>item.id===collectionId&&!item.deleted);
    if(!item||!collection)throw new Error('unavailable');
    if(!check.signal.aborted){setAccess({course:item,allowDownload:collection.allow_download!==false,allowExternalImages:externalImagesForVerifiedCollection(collection.kind)});setFailed(false);}
   }catch{
    if(!check.signal.aborted){setAccess(null);setFailed(true);}
   }finally{if(pending===check)pending=undefined;}
  }
  const accessChanged=(event:Event)=>{
   const detail=(event as CustomEvent<{connected:boolean;accessMode?:'normal'|'exam'}>).detail;
   if(!detail||typeof detail.connected!=='boolean')return;
   if(!detail.connected||detail.accessMode==='exam'){
    accessMode.current='blocked';pending?.abort();setAccess(null);setFailed(true);setStreamBlocked(true);return;
   }
   if(detail.accessMode==='normal'){
    accessMode.current='normal';setStreamBlocked(false);void verify();
   }
  };
  const restored=(event:PageTransitionEvent)=>{if(event.persisted)void verify();};
  window.addEventListener('smartcourse-access-updated',accessChanged);
  window.addEventListener('pageshow',restored);
  void verify();
  return()=>{life.abort();pending?.abort();window.removeEventListener('smartcourse-access-updated',accessChanged);
   window.removeEventListener('pageshow',restored);};
 },[classId,collectionId,course.id,retry]);
 if(!access)return <Panel>{failed?<><ErrorMessage message={streamBlocked?'课程访问验证连接已中断或当前访问受限。':'课程内容已不可访问。'}/>{streamBlocked?
  <button type="button" className="secondary" onClick={()=>window.location.reload()}>重新连接</button>:
  <button type="button" className="secondary" onClick={()=>{setFailed(false);requestAgain(n=>n+1);}}>重新检查</button>}</>:<p role="status">正在检查课程访问权限…</p>}</Panel>;
 return <LearningPane key={access.course.content_revision} course={access.course} classId={classId}
  allowDownload={access.allowDownload&&allowDownload!==false} allowExternalImages={access.allowExternalImages} trackProgress={trackProgress}/>;
}

function LearningPane({course,classId,allowDownload=true,trackProgress=true,allowExternalImages=false}:LearningProps){
 const {userId}=useContext(CurrentAvatarContext);
 const rawBlocks=courseBlocks(course),blocks=hasPublishedCourseBlocks(rawBlocks)?rawBlocks:null;
 const onlyBlock=blocks?.length===1?blocks[0]:null;
 // Preserve the legacy single-upload progress contract. Mixed videos cannot
 // report offsets against another video or against an entire multi-block item.
 const tracksVideo=course.kind==='video'&&(!blocks||(onlyBlock?.kind==='video'&&!!course.asset_id&&onlyBlock.asset_id===course.asset_id));
 const managedAssetId=!blocks||tracksVideo?course.asset_id:null;
 const subtitleId=onlyBlock?.kind==='video'?(onlyBlock.subtitle_asset_id??course.subtitle_asset_id):course.subtitle_asset_id;
 const video=useRef<HTMLVideoElement>(null),submit=useRef<(confirm:boolean)=>Promise<void>>(async()=>{});
 const [progress,setProgress]=useState<Progress>({completed:false,active_seconds:0,watched_ratio:0,last_position:0}),[error,setError]=useState(''),[media,setMedia]=useState<any>(null),[busy,setBusy]=useState(false);
 const videoSrc=managedAssetId?'/api/v1/assets/'+encodeURIComponent(managedAssetId):'';
 const [learningError,setLearningError]=useState(''),[readError,setReadError]=useState('');
 const retryProgress=useRef<(()=>void)|null>(null),readingScroll=useRef<(()=>void)|null>(null);
 const noteReadingScroll=trackProgress?()=>readingScroll.current?.():undefined;
 const [metadataRevision,setMetadataRevision]=useState(0),[metadataLoading,setMetadataLoading]=useState(false);
 const html=useMemo(()=>blocks?'':assetHtml(course.body_html,allowExternalImages),[blocks,course.body_html,allowExternalImages]);
 const videoRetryPosition=useRef<number|null>(null);
 useEffect(()=>{
  setMedia(null);setError('');videoRetryPosition.current=null;
 },[managedAssetId]);
 useEffect(()=>{
  if(!managedAssetId){setMetadataLoading(false);return;}
  const controller=new AbortController();
  setMetadataLoading(true);setError('');
  void request(`/assets/${managedAssetId}/metadata`,'GET',undefined,controller.signal).then(value=>{
   if(controller.signal.aborted)return;
   setMedia(value);
  }).catch(e=>{if(!controller.signal.aborted)setError((e as Error).message);}).finally(()=>{if(!controller.signal.aborted)setMetadataLoading(false);});
  return()=>controller.abort();
 },[managedAssetId,metadataRevision]);
 useEffect(()=>{
  if(!trackProgress)return;
  let disposed=false,lastTick=Date.now(),lastInteraction=Date.now(),lastPosition=0,lastVideoWall=Date.now();
  let restore:(()=>void)|null=null,initialized=false,loadingProgress=false,baselineKnown=false,playbackChosen=false;
  const resume=new LearningResume(),progressRead=new AbortController();
  const element=video.current;
  setLearningError('');setReadError('');setProgress({completed:false,active_seconds:0,watched_ratio:0,last_position:0});
  const restorePosition=(position:number)=>{
   if(!element||!resume.prepare(position,element.currentTime))return;
   if(restore)element.removeEventListener('loadedmetadata',restore);
   restore=()=>{if(disposed)return;const saved=resume.restore(element.duration);if(saved!==null){videoRetryPosition.current=null;element.currentTime=saved;}seek();};
   if(element.readyState>0)restore();else element.addEventListener('loadedmetadata',restore,{once:true});
  };
  const path=`/classes/${classId}/items/${course.id}/learning` as const;
  const events=new LearningEvents(course.revision,async event=>{
   // A temporary failure to read the old progress must not discard new learning
   // or overwrite a resume point which hasn't been loaded or changed by playback.
   const body=tracksVideo&&!baselineKnown&&!playbackChosen?{...event,last_position:undefined}:event;
   const value=await withRequestTimeout(signal=>request<Progress>(path,'POST',body,signal),{message:'保存学习进度超时，将自动重试。'});
   if(!disposed){if(!baselineKnown)restorePosition(value.last_position);baselineKnown=true;setProgress(value);setLearningError('');setReadError('');}
  });
  const interact=()=>{lastInteraction=Date.now();};
  const seek=()=>{if(element)lastPosition=element.currentTime;lastVideoWall=Date.now();};
  const choosePosition=()=>{playbackChosen=true;resume.beginPlayback();seek();};
  const visible=()=>document.visibilityState==='visible'&&document.hasFocus();
  // A resized prose viewport no longer sends its own scrolls to window.
  // Reuse this reader's visible interaction clock without an additional send.
  const innerReadingScroll=()=>{if(visible())interact();};readingScroll.current=innerReadingScroll;
  const time=()=>{if(!element)return;const now=Date.now(),position=element.currentTime;const length=position-lastPosition;
   if(visible()&&!element.seeking&&!element.paused&&length>0&&length<=(now-lastVideoWall)/1000*element.playbackRate+1.5)events.addRange(lastPosition,position);
   lastPosition=position;lastVideoWall=now;
  };
  const flush=async(confirm=false,final=false)=>{
   if(!initialized)return;
   try{await events.flush(resume.pending??element?.currentTime??0,confirm,final);}
   catch(e){if(!disposed)setLearningError((e as Error).message);}
  };
  const loadProgress=async()=>{
   if(loadingProgress||disposed)return;loadingProgress=true;
   try{
    const data=await withRequestTimeout(signal=>request(`/classes/${classId}/progress?item_id=${course.id}`,'GET',undefined,signal),{signal:progressRead.signal,message:'读取学习进度超时。'});
    if(disposed)return;
    const old=data.items.find((p:any)=>p.item_id===course.id&&p.revision===course.revision);
    if(!baselineKnown&&old){setProgress(p=>({...p,...old}));restorePosition(old.last_position);}
    baselineKnown=true;setReadError('');initialized=true;await flush();
   }catch(e){
    if(disposed)return;
    setReadError((e as Error).message);
    if(!(e instanceof ApiError)||[0,408,429].includes(e.status)||e.status>=500){
     // The write path already authenticates independently and returns full progress.
     initialized=true;await flush();
    }
   }
   finally{loadingProgress=false;}
  };
  submit.current=flush;const retry=()=>void loadProgress();retryProgress.current=retry;retry();
  element?.addEventListener('timeupdate',time);element?.addEventListener('seeking',choosePosition);element?.addEventListener('seeked',seek);element?.addEventListener('play',choosePosition);
  for(const event of ['pointerdown','keydown','touchstart','scroll'])window.addEventListener(event,interact,{passive:true});
  const ticking=setInterval(()=>{const now=Date.now(),delta=Math.min(3,(now-lastTick)/1000);lastTick=now;if(visible()&&(tracksVideo?!!element&&!element.paused&&!element.seeking:now-lastInteraction<120000))events.addSeconds(delta);},1000);
  // This schedules only idempotent writes; it never retries a GET on a clock.
  const saving=setInterval(()=>{if(initialized)void flush();},15000);
  return()=>{disposed=true;progressRead.abort();if(retryProgress.current===retry)retryProgress.current=null;if(readingScroll.current===innerReadingScroll)readingScroll.current=null;clearInterval(ticking);clearInterval(saving);element?.removeEventListener('timeupdate',time);element?.removeEventListener('seeking',choosePosition);element?.removeEventListener('seeked',seek);element?.removeEventListener('play',choosePosition);if(restore)element?.removeEventListener('loadedmetadata',restore);for(const event of ['pointerdown','keydown','touchstart','scroll'])window.removeEventListener(event,interact);void flush(false,true);element?.pause();};
 },[classId,course.id,course.revision,trackProgress,tracksVideo]);
 const legacyVideo=tracksVideo&&managedAssetId?<CourseVideoPlayer key={managedAssetId} ref={video} assetId={managedAssetId}
  subtitleId={subtitleId} title={course.title} allowCompatibility={trackProgress} trackVideoProgress={trackProgress}
  retryPositionRef={videoRetryPosition}/>:null;
 return <Panel><p className="eyebrow">{course.chapter||'课程内容'}</p><h1>{course.title}</h1><ErrorMessage message={error}/><ErrorMessage message={learningError}/>{readError&&<><ErrorMessage message={readError}/><button type="button" className="secondary" onClick={()=>retryProgress.current?.()}>重新读取学习进度</button></>}{blocks?<PublishedCourseReader blocks={blocks} userId={userId} courseId={course.id} contentRevision={course.content_revision} allowDownload={allowDownload} allowExternalImages={allowExternalImages} allowCompatibility={trackProgress} onReadingScroll={noteReadingScroll} legacyVideo={tracksVideo?<>{legacyVideo}{allowDownload&&managedAssetId&&<a className="text-button" href={`/api/v1/assets/${managedAssetId}`} target="_blank" rel="noopener noreferrer">查看视频原文件</a>}</>:undefined}/>:<>{legacyVideo}{course.asset_id&&course.kind==='file'&&media?.media_type?.startsWith('video/')&&<ResizableCourseVideo label={course.title+'视频高度'}><AdaptiveVideo className="course-video" controls playsInline crossOrigin="anonymous" src={videoSrc} codec={media.metadata?.codec}/></ResizableCourseVideo>} {course.asset_id&&course.kind==='document'&&(media?.preview_ready?<><CourseWorksheetPreview key={course.asset_id} previews={media.metadata?.worksheet_previews}/><Suspense fallback={<p>正在加载文档查看器…</p>}><PdfViewer title={course.title} url={`/api/v1/assets/${course.asset_id}/preview`} downloadUrl={allowDownload? `/api/v1/assets/${course.asset_id}`:undefined} presentationAction={media?.media_type==='application/pdf'||isPowerPointMediaType(media?.media_type)?powerpointPresentationAction:undefined}/></Suspense></>:<div className="upload-box"><p className="muted">{media?.state==='failed'?'文档处理失败，请联系教师重新处理。':'正在准备文档预览…'}</p><button type="button" className="secondary" disabled={metadataLoading} onClick={()=>setMetadataRevision(value=>value+1)}>刷新状态</button></div>)}{html.trim()&&<ResizableCourseText key={course.id} title={course.title} onReadingScroll={noteReadingScroll}><div className="markdown-body" onErrorCapture={event=>{if(event.target instanceof HTMLImageElement)retryAssetMedia(event.target);}} dangerouslySetInnerHTML={{__html:html}}/></ResizableCourseText>}{course.asset_id&&allowDownload&&!(course.kind==='document'&&media?.preview_ready)&&<a className="text-button course-original-link" href={`/api/v1/assets/${course.asset_id}`} target="_blank" rel="noopener noreferrer"><Download size={15} aria-hidden="true"/><span>查看原文件</span></a>}
</>}
 {trackProgress&&<div className="learning-status"><span className={progress.completed?'complete':'muted'}>{progress.completed?<CheckCircle2 size={17}/>:<Clock size={17}/>} {progress.completed?'已完成':tracksVideo?`有效观看 ${Math.round((progress.watched_ratio||0)*100)}%`:`有效阅读 ${Math.floor(progress.active_seconds)} 秒${course.reading_seconds>0?` / ${course.reading_seconds} 秒`: ``}`}</span>{!tracksVideo&&!progress.completed&&<button disabled={busy||progress.active_seconds<course.reading_seconds} onClick={async()=>{setBusy(true);await submit.current(true);setBusy(false);}}>确认完成</button>}</div>}</Panel>;
}

import {useContext,useEffect,useRef,useState,useMemo,lazy,Suspense} from 'react';
import {CheckCircle2,Clock,Download} from 'lucide-react';
import {authorizedFetch,request,type Collection,type Course} from '../lib/api';
import {Panel,ErrorMessage} from './ui';
import CourseVideoPlayer from './CourseVideoPlayer';
import CourseWorksheetPreview from './CourseWorksheetPreview';
import AdaptiveVideo from './AdaptiveVideo';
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
 useEffect(()=>{
  const life=new AbortController();
  let busy=false;
  async function verify(){
   if(busy||life.signal.aborted||document.visibilityState==='hidden')return;
   busy=true;
   try{
    const data=await withRequestTimeout(async signal=>{
     const encodedCollection=encodeURIComponent(collectionId),encodedClass=encodeURIComponent(classId);
     const [itemResponse,collectionResponse]=await Promise.all([
      authorizedFetch(`/collections/${encodedCollection}/items?class_id=${encodedClass}&item_id=${encodeURIComponent(course.id)}`,{method:'GET',cache:'no-store',signal}),
      authorizedFetch(`/classes/${encodedClass}/collections`,{method:'GET',cache:'no-store',signal}),
     ]);
     if(!itemResponse.ok||!collectionResponse.ok)throw new Error('unavailable');
     return await Promise.all([itemResponse.json(),collectionResponse.json()]) as [{items:WithBlocks[]},{items:Collection[]}];
    },{signal:life.signal});
    const [items,collections]=data;
    const item=items.items.find(item=>item.id===course.id&&!item.deleted),collection=collections.items.find(item=>item.id===collectionId&&!item.deleted);
    if(!item||!collection)throw new Error('unavailable');
    if(!life.signal.aborted){setAccess({course:item,allowDownload:collection.allow_download!==false,allowExternalImages:externalImagesForVerifiedCollection(collection.kind)});setFailed(false);}
   }catch{
    if(!life.signal.aborted){setAccess(null);setFailed(true);}
   }finally{busy=false;}
  }
  const recheck=()=>void verify();
  recheck();
  const tick=window.setInterval(recheck,30_000);
  window.addEventListener('focus',recheck);
  window.addEventListener('pageshow',recheck);
  document.addEventListener('visibilitychange',recheck);
  return()=>{life.abort();window.clearInterval(tick);window.removeEventListener('focus',recheck);
   window.removeEventListener('pageshow',recheck);document.removeEventListener('visibilitychange',recheck);};
 },[classId,collectionId,course.id,retry]);
 if(!access)return <Panel>{failed?<><ErrorMessage message="课程内容已不可访问。"/><button type="button" className="secondary"
  onClick={()=>{setFailed(false);requestAgain(n=>n+1);}}>重新检查</button></>:<p role="status">正在检查课程访问权限…</p>}</Panel>;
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
 const [learningError,setLearningError]=useState('');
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
  let restore:(()=>void)|null=null,initialized=false,loadingProgress=false;
  const resume=new LearningResume(),progressRead=new AbortController();
  const element=video.current;
  setLearningError('');setProgress({completed:false,active_seconds:0,watched_ratio:0,last_position:0});
  const path=`/classes/${classId}/items/${course.id}/learning` as const;
  const events=new LearningEvents(course.revision,async event=>{
   const value=await withRequestTimeout(signal=>request<Progress>(path,'POST',event,signal),{message:'保存学习进度超时，将自动重试。'});
   if(!disposed){setProgress(value);setLearningError('');}
  });
  const interact=()=>{lastInteraction=Date.now();};
  const seek=()=>{if(element)lastPosition=element.currentTime;lastVideoWall=Date.now();};
  const choosePosition=()=>{resume.beginPlayback();seek();};
  const visible=()=>document.visibilityState==='visible'&&document.hasFocus();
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
    const data=await withRequestTimeout(signal=>request(`/classes/${classId}/progress?item_id=${course.id}`,'GET',undefined,signal),{signal:progressRead.signal,message:'读取学习进度超时，将自动重试。'});
    if(disposed)return;
    const old=data.items.find((p:any)=>p.item_id===course.id&&p.revision===course.revision);
    if(old){setProgress(p=>({...p,...old}));if(element&&resume.prepare(old.last_position,element.currentTime)){
     restore=()=>{if(disposed)return;const position=resume.restore(element.duration);if(position!==null){videoRetryPosition.current=null;element.currentTime=position;}seek();};
     if(element.readyState>0)restore();else element.addEventListener('loadedmetadata',restore,{once:true});
    }}
    initialized=true;await flush();
   }catch(e){if(!disposed)setLearningError((e as Error).message);}
   finally{loadingProgress=false;}
  };
  submit.current=flush;void loadProgress();
  element?.addEventListener('timeupdate',time);element?.addEventListener('seeking',choosePosition);element?.addEventListener('seeked',seek);element?.addEventListener('play',choosePosition);
  for(const event of ['pointerdown','keydown','touchstart','scroll'])window.addEventListener(event,interact,{passive:true});
  const ticking=setInterval(()=>{const now=Date.now(),delta=Math.min(3,(now-lastTick)/1000);lastTick=now;if(visible()&&(tracksVideo?!!element&&!element.paused&&!element.seeking:now-lastInteraction<120000))events.addSeconds(delta);},1000);
  const saving=setInterval(()=>{if(initialized)void flush();else void loadProgress();},15000);
  return()=>{disposed=true;progressRead.abort();clearInterval(ticking);clearInterval(saving);element?.removeEventListener('timeupdate',time);element?.removeEventListener('seeking',choosePosition);element?.removeEventListener('seeked',seek);element?.removeEventListener('play',choosePosition);if(restore)element?.removeEventListener('loadedmetadata',restore);for(const event of ['pointerdown','keydown','touchstart','scroll'])window.removeEventListener(event,interact);void flush(false,true);element?.pause();};
 },[classId,course.id,course.revision,trackProgress,tracksVideo]);
 const legacyVideo=tracksVideo&&managedAssetId?<CourseVideoPlayer key={managedAssetId} ref={video} assetId={managedAssetId}
  subtitleId={subtitleId} title={course.title} allowCompatibility={trackProgress} trackVideoProgress={trackProgress}
  retryPositionRef={videoRetryPosition}/>:null;
 return <Panel><p className="eyebrow">{course.chapter||'课程内容'}</p><h1>{course.title}</h1><ErrorMessage message={error}/><ErrorMessage message={learningError}/>{blocks?<PublishedCourseReader blocks={blocks} userId={userId} courseId={course.id} contentRevision={course.content_revision} allowDownload={allowDownload} allowExternalImages={allowExternalImages} allowCompatibility={trackProgress} legacyVideo={tracksVideo?<>{legacyVideo}{allowDownload&&managedAssetId&&<a className="text-button" href={`/api/v1/assets/${managedAssetId}`} target="_blank" rel="noopener noreferrer">查看视频原文件</a>}</>:undefined}/>:<>{legacyVideo}{course.asset_id&&course.kind==='file'&&media?.media_type?.startsWith('video/')&&<AdaptiveVideo className="course-video" controls playsInline crossOrigin="anonymous" src={videoSrc} codec={media.metadata?.codec}/>} {course.asset_id&&course.kind==='document'&&(media?.preview_ready?<><CourseWorksheetPreview key={course.asset_id} previews={media.metadata?.worksheet_previews}/><Suspense fallback={<p>正在加载文档查看器…</p>}><PdfViewer title={course.title} url={`/api/v1/assets/${course.asset_id}/preview`}/></Suspense></>:<div className="upload-box"><p className="muted">{media?.state==='failed'?'文档处理失败，请联系教师重新处理。':'正在准备文档预览…'}</p><button type="button" className="secondary" disabled={metadataLoading} onClick={()=>setMetadataRevision(value=>value+1)}>刷新状态</button></div>)}<div className="markdown-body" onErrorCapture={event=>{if(event.target instanceof HTMLImageElement)retryAssetMedia(event.target);}} dangerouslySetInnerHTML={{__html:html}}/>{course.asset_id&&allowDownload&&<a className="text-button" href={`/api/v1/assets/${course.asset_id}`} target="_blank" rel="noopener noreferrer"><Download size={15}/>查看原文件</a>}
</>}
 {trackProgress&&<div className="learning-status"><span className={progress.completed?'complete':'muted'}>{progress.completed?<CheckCircle2 size={17}/>:<Clock size={17}/>} {progress.completed?'已完成':tracksVideo?`有效观看 ${Math.round((progress.watched_ratio||0)*100)}%`:`有效阅读 ${Math.floor(progress.active_seconds)} 秒 / ${course.reading_seconds} 秒`}</span>{!tracksVideo&&!progress.completed&&<button disabled={busy||progress.active_seconds<course.reading_seconds} onClick={async()=>{setBusy(true);await submit.current(true);setBusy(false);}}>确认完成</button>}</div>}</Panel>;
}
